import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { sha256, stableJson } from "../lib/hash.js";
import {
  ALL_AGENT_TASK_TOKEN_SCOPES,
  type AgentTaskTokenClaims,
  type AgentTaskTokenScope
} from "./contracts.js";

const TOKEN_HEADER = Object.freeze({ alg: "HS256", typ: "MORPH-AGENT-TASK", v: 1 });
const TOKEN_CLAIM_KEYS = [
  "agentId",
  "contractId",
  "contractRevision",
  "exp",
  "iat",
  "jti",
  "scopes",
  "taskId",
  "workspaceId"
] as const;

export const DEFAULT_AGENT_TASK_TOKEN_TTL_SECONDS = 300;

export interface AgentPrincipal {
  readonly agentId: string;
  readonly workspaceId: string;
}

export interface AgentBootstrapCredential {
  readonly agentId: string;
  readonly workspaceId: string;
  readonly tokenHash: string;
  readonly status: "active" | "revoked";
}

export interface RawAgentBootstrapCredential extends AgentPrincipal {
  readonly token: string;
}

export interface AgentBootstrapAuthenticatorOptions {
  readonly credentials?: readonly (AgentBootstrapCredential | RawAgentBootstrapCredential)[];
}

export class AgentAuthError extends Error {
  readonly statusCode: number;

  constructor(readonly code: string, message: string, statusCode = 401) {
    super(message);
    this.name = "AgentAuthError";
    this.statusCode = statusCode;
  }
}

/** Authenticates the bootstrap credential used only to create an Agent task. */
export class AgentBootstrapAuthenticator {
  private readonly credentials: readonly AgentBootstrapCredential[];

  constructor(options: AgentBootstrapAuthenticatorOptions = {}) {
    this.credentials = (options.credentials ?? readBootstrapCredentialFromEnvironment()).map((credential) => {
      const normalized = "token" in credential
        ? {
            agentId: credential.agentId,
            workspaceId: credential.workspaceId,
            tokenHash: sha256(validateRawCredential(credential.token)),
            status: "active" as const
          }
        : credential;
      validatePrincipal(normalized);
      if (!/^sha256:[a-f0-9]{64}$/.test(normalized.tokenHash)) {
        throw new Error("Agent bootstrap tokenHash must be a sha256 hash");
      }
      return Object.freeze({ ...normalized });
    });
  }

  get configured(): boolean {
    return this.credentials.some((credential) => credential.status === "active");
  }

  authorizeBearer(authorizationHeader: string | undefined): AgentPrincipal {
    if (!this.configured) {
      throw new AgentAuthError(
        "AgentBootstrapNotConfigured",
        "No external Agent bootstrap credential is configured",
        503
      );
    }
    const token = parseBearerToken(authorizationHeader, "AgentBootstrapCredentialRequired");
    const presentedHash = sha256(token);
    let match: AgentBootstrapCredential | undefined;
    // Always compare against every configured hash so credential position is
    // not observable through early-return timing.
    for (const credential of this.credentials) {
      const equal = safeEqual(credential.tokenHash, presentedHash);
      if (equal && credential.status === "active") match = credential;
    }
    if (!match) {
      throw new AgentAuthError(
        "AgentBootstrapCredentialInvalid",
        "The external Agent bootstrap credential is invalid"
      );
    }
    return Object.freeze({ agentId: match.agentId, workspaceId: match.workspaceId });
  }
}

export interface AgentTaskTokenRecord {
  readonly jti: string;
  readonly tokenHash: string;
  readonly agentId: string;
  readonly workspaceId: string;
  readonly taskId: string;
  readonly contractId: string;
  readonly contractRevision: number;
  readonly scopes: readonly AgentTaskTokenScope[];
  readonly issuedAt: string;
  readonly expiresAt: string;
  readonly revokedAt?: string;
}

/** Persistence boundary. Implementations never receive or store the raw token. */
export interface AgentTaskTokenRepository {
  put(record: AgentTaskTokenRecord): void;
  findByJti(jti: string): AgentTaskTokenRecord | undefined;
  revoke(jti: string, revokedAt: string): void;
}

export class InMemoryAgentTaskTokenRepository implements AgentTaskTokenRepository {
  private readonly records = new Map<string, AgentTaskTokenRecord>();

  put(record: AgentTaskTokenRecord): void {
    this.records.set(record.jti, freezeTokenRecord(record));
  }

  findByJti(jti: string): AgentTaskTokenRecord | undefined {
    return this.records.get(jti);
  }

  revoke(jti: string, revokedAt: string): void {
    const record = this.records.get(jti);
    if (!record) return;
    this.records.set(jti, freezeTokenRecord({ ...record, revokedAt }));
  }
}

export interface AgentTaskTokenServiceOptions {
  readonly signingSecret?: string;
  readonly ttlSeconds?: number;
  readonly now?: () => Date;
  readonly createJti?: () => string;
}

export interface IssueAgentTaskTokenInput extends AgentPrincipal {
  readonly taskId: string;
  readonly contractId: string;
  readonly contractRevision: number;
  readonly scopes?: readonly AgentTaskTokenScope[];
}

export interface AgentTaskTokenGrant {
  readonly token: string;
  readonly claims: AgentTaskTokenClaims;
  readonly expiresAt: string;
}

export interface AgentTaskTokenExpectation {
  readonly agentId?: string;
  readonly workspaceId?: string;
  readonly taskId: string;
  readonly contractId?: string;
  readonly contractRevision: number;
  readonly requiredScopes: readonly AgentTaskTokenScope[];
}

/**
 * Issues short-lived, task-scoped HMAC Bearer tokens. Signature, persisted token
 * hash, and all authority bindings are checked on every authentication.
 */
export class AgentTaskTokenService {
  private readonly signingSecret: string;
  private readonly ttlSeconds: number;
  private readonly now: () => Date;
  private readonly createJti: () => string;

  constructor(
    private readonly repository: AgentTaskTokenRepository,
    options: AgentTaskTokenServiceOptions = {}
  ) {
    this.signingSecret = resolveTaskTokenSecret(options.signingSecret);
    this.ttlSeconds = resolveTaskTokenTtl(options.ttlSeconds);
    this.now = options.now ?? (() => new Date());
    this.createJti = options.createJti ?? (() => randomBytes(24).toString("base64url"));
  }

  issue(input: IssueAgentTaskTokenInput): AgentTaskTokenGrant {
    validatePrincipal(input);
    requireNonEmpty(input.taskId, "taskId");
    requireNonEmpty(input.contractId, "contractId");
    requirePositiveInteger(input.contractRevision, "contractRevision");
    const scopes = normalizeScopes(input.scopes ?? ALL_AGENT_TASK_TOKEN_SCOPES);
    const now = this.now();
    const iat = Math.floor(now.getTime() / 1_000);
    const exp = iat + this.ttlSeconds;
    const claims: AgentTaskTokenClaims = Object.freeze({
      agentId: input.agentId,
      workspaceId: input.workspaceId,
      taskId: input.taskId,
      contractId: input.contractId,
      contractRevision: input.contractRevision,
      scopes,
      iat,
      exp,
      jti: validateJti(this.createJti())
    });
    const token = this.sign(claims);
    const record: AgentTaskTokenRecord = freezeTokenRecord({
      jti: claims.jti,
      tokenHash: sha256(token),
      agentId: claims.agentId,
      workspaceId: claims.workspaceId,
      taskId: claims.taskId,
      contractId: claims.contractId,
      contractRevision: claims.contractRevision,
      scopes: claims.scopes,
      issuedAt: new Date(claims.iat * 1_000).toISOString(),
      expiresAt: new Date(claims.exp * 1_000).toISOString()
    });
    this.repository.put(record);
    return Object.freeze({ token, claims, expiresAt: record.expiresAt });
  }

  authenticateBearer(
    authorizationHeader: string | undefined,
    expectation: AgentTaskTokenExpectation
  ): AgentTaskTokenClaims {
    const token = parseBearerToken(authorizationHeader, "AgentTaskTokenRequired");
    const claims = this.verifySignatureAndDecode(token);
    validateExpectation(expectation);

    const record = this.repository.findByJti(claims.jti);
    if (!record || !safeEqual(record.tokenHash, sha256(token))) {
      throw new AgentAuthError("AgentTaskTokenInvalid", "The Agent task token is invalid");
    }
    if (record.revokedAt) {
      throw new AgentAuthError("AgentTaskTokenRevoked", "The Agent task token has been revoked");
    }
    const nowMs = this.now().getTime();
    if (claims.exp * 1_000 <= nowMs || Date.parse(record.expiresAt) <= nowMs) {
      throw new AgentAuthError("AgentTaskTokenExpired", "The Agent task token has expired");
    }
    if (claims.iat * 1_000 > nowMs + 5_000) {
      throw new AgentAuthError("AgentTaskTokenInvalid", "The Agent task token was issued in the future");
    }

    assertRecordMatchesClaims(record, claims);
    assertExpectedBinding(claims, expectation);
    return claims;
  }

  revoke(jti: string): void {
    this.repository.revoke(validateJti(jti), this.now().toISOString());
  }

  private sign(claims: AgentTaskTokenClaims): string {
    const header = Buffer.from(stableJson(TOKEN_HEADER)).toString("base64url");
    const payload = Buffer.from(stableJson(claims)).toString("base64url");
    const signed = `${header}.${payload}`;
    const signature = createHmac("sha256", this.signingSecret).update(signed).digest("base64url");
    return `${signed}.${signature}`;
  }

  private verifySignatureAndDecode(token: string): AgentTaskTokenClaims {
    const parts = token.split(".");
    if (parts.length !== 3 || parts.some((part) => !part || !/^[A-Za-z0-9_-]+$/.test(part))) {
      throw new AgentAuthError("AgentTaskTokenMalformed", "The Agent task token is malformed");
    }
    const signed = `${parts[0]}.${parts[1]}`;
    const expected = createHmac("sha256", this.signingSecret).update(signed).digest("base64url");
    if (!safeEqual(expected, parts[2])) {
      throw new AgentAuthError("AgentTaskTokenInvalid", "The Agent task token signature is invalid");
    }

    let header: unknown;
    let payload: unknown;
    try {
      header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
      payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    } catch {
      throw new AgentAuthError("AgentTaskTokenMalformed", "The Agent task token payload is malformed");
    }
    if (stableJson(header) !== stableJson(TOKEN_HEADER)) {
      throw new AgentAuthError("AgentTaskTokenInvalid", "The Agent task token header is invalid");
    }
    return validateClaims(payload);
  }
}

function readBootstrapCredentialFromEnvironment(): readonly RawAgentBootstrapCredential[] {
  const token = process.env.MORPH_AGENT_BOOTSTRAP_TOKEN?.trim();
  if (!token) return [];
  return [{
    token,
    agentId: process.env.MORPH_AGENT_BOOTSTRAP_AGENT_ID?.trim() || "external-agent",
    workspaceId: process.env.MORPH_AGENT_BOOTSTRAP_WORKSPACE_ID?.trim() || "demo"
  }];
}

function resolveTaskTokenSecret(option: string | undefined): string {
  const configured = option?.trim() || process.env.MORPH_AGENT_TASK_TOKEN_SECRET?.trim();
  if (!configured) return randomBytes(32).toString("base64url");
  if (configured.length < 32) {
    throw new Error("MORPH_AGENT_TASK_TOKEN_SECRET must contain at least 32 characters");
  }
  return configured;
}

function resolveTaskTokenTtl(option: number | undefined): number {
  const configured = option ?? readOptionalNumber(process.env.MORPH_AGENT_TASK_TOKEN_TTL_SECONDS);
  const ttl = configured ?? DEFAULT_AGENT_TASK_TOKEN_TTL_SECONDS;
  if (!Number.isInteger(ttl) || ttl < 30 || ttl > 3_600) {
    throw new Error("MORPH_AGENT_TASK_TOKEN_TTL_SECONDS must be an integer from 30 to 3600");
  }
  return ttl;
}

function readOptionalNumber(value: string | undefined): number | undefined {
  if (!value?.trim()) return undefined;
  return Number(value);
}

function validateClaims(payload: unknown): AgentTaskTokenClaims {
  if (!isPlainObject(payload)) {
    throw new AgentAuthError("AgentTaskTokenMalformed", "The Agent task token claims are malformed");
  }
  const keys = Object.keys(payload).sort();
  if (keys.length !== TOKEN_CLAIM_KEYS.length || keys.some((key, index) => key !== TOKEN_CLAIM_KEYS[index])) {
    throw new AgentAuthError("AgentTaskTokenMalformed", "The Agent task token has unexpected claims");
  }
  const claims = payload as unknown as AgentTaskTokenClaims;
  try {
    validatePrincipal(claims);
    requireNonEmpty(claims.taskId, "taskId");
    requireNonEmpty(claims.contractId, "contractId");
    requirePositiveInteger(claims.contractRevision, "contractRevision");
    requireNonNegativeInteger(claims.iat, "iat");
    requirePositiveInteger(claims.exp, "exp");
    if (claims.exp <= claims.iat) throw new Error("exp must be after iat");
    validateJti(claims.jti);
    const scopes = normalizeScopes(claims.scopes);
    return Object.freeze({ ...claims, scopes });
  } catch (error) {
    throw new AgentAuthError(
      "AgentTaskTokenMalformed",
      error instanceof Error ? `The Agent task token claims are malformed: ${error.message}` : "Malformed claims"
    );
  }
}

function assertRecordMatchesClaims(record: AgentTaskTokenRecord, claims: AgentTaskTokenClaims): void {
  const stringBindings: Array<[string, string]> = [
    [record.jti, claims.jti],
    [record.agentId, claims.agentId],
    [record.workspaceId, claims.workspaceId],
    [record.taskId, claims.taskId],
    [record.contractId, claims.contractId],
    [record.issuedAt, new Date(claims.iat * 1_000).toISOString()],
    [record.expiresAt, new Date(claims.exp * 1_000).toISOString()]
  ];
  const matches = stringBindings.every(([left, right]) => safeEqual(left, right)) &&
    record.contractRevision === claims.contractRevision &&
    safeEqual(stableJson(record.scopes), stableJson(claims.scopes));
  if (!matches) {
    throw new AgentAuthError("AgentTaskTokenInvalid", "The Agent task token record binding is invalid");
  }
}

function assertExpectedBinding(claims: AgentTaskTokenClaims, expected: AgentTaskTokenExpectation): void {
  const matches = safeEqual(claims.taskId, expected.taskId) &&
    claims.contractRevision === expected.contractRevision &&
    (!expected.contractId || safeEqual(claims.contractId, expected.contractId)) &&
    (!expected.agentId || safeEqual(claims.agentId, expected.agentId)) &&
    (!expected.workspaceId || safeEqual(claims.workspaceId, expected.workspaceId));
  if (!matches) {
    throw new AgentAuthError(
      "AgentTaskTokenBindingMismatch",
      "The Agent task token is not valid for this task contract",
      403
    );
  }
  const granted = new Set(claims.scopes);
  const missing = expected.requiredScopes.filter((scope) => !granted.has(scope));
  if (missing.length > 0) {
    throw new AgentAuthError(
      "AgentTaskTokenScopeForbidden",
      `The Agent task token is missing required scope: ${missing.join(", ")}`,
      403
    );
  }
}

function validateExpectation(expectation: AgentTaskTokenExpectation): void {
  requireNonEmpty(expectation.taskId, "taskId");
  if (expectation.contractId !== undefined) requireNonEmpty(expectation.contractId, "contractId");
  requirePositiveInteger(expectation.contractRevision, "contractRevision");
  if (!Array.isArray(expectation.requiredScopes) || expectation.requiredScopes.length === 0) {
    throw new Error("requiredScopes must contain at least one scope");
  }
  normalizeScopes(expectation.requiredScopes);
}

function normalizeScopes(scopes: readonly AgentTaskTokenScope[]): readonly AgentTaskTokenScope[] {
  if (!Array.isArray(scopes) || scopes.length === 0) throw new Error("scopes must not be empty");
  const valid = new Set<string>(ALL_AGENT_TASK_TOKEN_SCOPES);
  const unique = new Set<string>();
  for (const scope of scopes) {
    if (!valid.has(scope)) throw new Error(`Unknown Agent task scope: ${scope}`);
    if (unique.has(scope)) throw new Error(`Duplicate Agent task scope: ${scope}`);
    unique.add(scope);
  }
  return Object.freeze([...scopes]);
}

function validatePrincipal(principal: AgentPrincipal): void {
  requireNonEmpty(principal.agentId, "agentId");
  requireNonEmpty(principal.workspaceId, "workspaceId");
}

function validateRawCredential(token: string): string {
  if (typeof token !== "string" || token.trim().length < 24 || token !== token.trim()) {
    throw new Error("Agent bootstrap token must contain at least 24 non-whitespace characters");
  }
  return token;
}

function validateJti(jti: string): string {
  if (typeof jti !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(jti)) {
    throw new Error("jti must be a 16-128 character base64url identifier");
  }
  return jti;
}

function parseBearerToken(header: string | undefined, missingCode: string): string {
  if (!header?.trim()) throw new AgentAuthError(missingCode, "A Bearer credential is required");
  const match = /^Bearer ([A-Za-z0-9._~-]+)$/.exec(header.trim());
  if (!match) throw new AgentAuthError(missingCode, "The Bearer credential is malformed");
  return match[1];
}

function freezeTokenRecord(record: AgentTaskTokenRecord): AgentTaskTokenRecord {
  return Object.freeze({ ...record, scopes: Object.freeze([...record.scopes]) });
}

function requireNonEmpty(value: string, field: string): void {
  if (typeof value !== "string" || value.trim().length === 0) throw new Error(`${field} must be non-empty`);
}

function requirePositiveInteger(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`${field} must be a positive integer`);
}

function requireNonNegativeInteger(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${field} must be a non-negative integer`);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

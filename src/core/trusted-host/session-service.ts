import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { sha256 } from "../lib/hash.js";
import type { MorphDatabase } from "../storage/database.js";

export const TRUSTED_HOST_SESSION_KIND = "trusted_host_session";
export const TRUSTED_HOST_COOKIE_NAME = "morph_trusted_host_session";

const DEFAULT_TRUSTED_HOST_ORIGINS = [
  "http://localhost:5173",
  "http://127.0.0.1:5173",
  "http://localhost:8787",
  "http://127.0.0.1:8787"
];

export interface TrustedHostSession {
  id: string;
  origin: string;
  sessionTokenHash: string;
  csrfTokenHash: string;
  status: "active" | "expired";
  issuedAt: string;
  expiresAt: string;
}

export interface TrustedHostSessionGrant {
  cookie: string;
  csrfToken: string;
  expiresAt: string;
}

export interface TrustedHostRequestCredentials {
  origin?: string;
  secFetchSite?: string;
  cookieHeader?: string;
  csrfToken?: string;
}

export interface TrustedHostSessionServiceOptions {
  allowedOrigins?: string[];
  signingSecret?: string;
  secureCookie?: boolean;
  ttlSeconds?: number;
  now?: () => Date;
}

export class TrustedHostSessionError extends Error {
  readonly statusCode = 403;
  readonly details?: unknown;

  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "TrustedHostSessionError";
  }
}

/**
 * Issues a short-lived browser session for Morph's own host shell. Raw session
 * and CSRF tokens are returned to the browser only; SQLite stores their hashes.
 */
export class TrustedHostSessionService {
  private readonly allowedOrigins: Set<string>;
  private readonly signingSecret: string;
  private readonly secureCookie: boolean;
  private readonly ttlSeconds: number;
  private readonly now: () => Date;

  constructor(
    private readonly db: MorphDatabase,
    options: TrustedHostSessionServiceOptions = {}
  ) {
    const configuredOrigins =
      options.allowedOrigins ?? readConfiguredOrigins(process.env.MORPH_TRUSTED_HOST_ORIGINS);
    this.allowedOrigins = new Set(configuredOrigins.map(normalizeConfiguredOrigin));
    this.signingSecret = resolveSigningSecret(options.signingSecret);
    this.secureCookie =
      options.secureCookie ?? readBoolean(process.env.MORPH_TRUSTED_HOST_COOKIE_SECURE, false);
    this.ttlSeconds =
      options.ttlSeconds ?? readTtlSeconds(process.env.MORPH_TRUSTED_HOST_SESSION_TTL_SECONDS);
    this.now = options.now ?? (() => new Date());
  }

  createSession(originHeader: string | undefined, secFetchSite: string | undefined): TrustedHostSessionGrant {
    const origin = this.requireAllowedOrigin(originHeader, secFetchSite);
    const now = this.now();
    const expiresAt = new Date(now.getTime() + this.ttlSeconds * 1_000);
    const sessionToken = randomBytes(32).toString("base64url");
    const csrfToken = randomBytes(32).toString("base64url");
    const sessionTokenHash = sha256(sessionToken);
    const session: TrustedHostSession = {
      id: `trusted_session_${sessionTokenHash.slice("sha256:".length)}`,
      origin,
      sessionTokenHash,
      csrfTokenHash: sha256(csrfToken),
      status: "active",
      issuedAt: now.toISOString(),
      expiresAt: expiresAt.toISOString()
    };

    this.db.transaction(() => {
      for (const stored of this.db.list<TrustedHostSession>(TRUSTED_HOST_SESSION_KIND)) {
        if (stored.data.status !== "active") continue;
        const expired = Date.parse(stored.data.expiresAt) <= now.getTime();
        if (!expired) continue;
        const status = "expired";
        this.db.put(
          TRUSTED_HOST_SESSION_KIND,
          stored.id,
          { ...stored.data, status },
          { status }
        );
      }
      this.db.put(TRUSTED_HOST_SESSION_KIND, session.id, session, { status: "active" });
    });

    const signedValue = this.signCookieValue(sessionToken);
    return {
      cookie: serializeCookie(signedValue, expiresAt, this.ttlSeconds, this.secureCookie),
      csrfToken,
      expiresAt: expiresAt.toISOString()
    };
  }

  authenticate(credentials: TrustedHostRequestCredentials): TrustedHostSession {
    const origin = this.requireAllowedOrigin(credentials.origin, credentials.secFetchSite);

    // These checks intentionally precede all database reads and writes.
    const signedCookie = readCookie(credentials.cookieHeader, TRUSTED_HOST_COOKIE_NAME);
    if (!signedCookie) {
      throw new TrustedHostSessionError(
        "TrustedHostSessionRequired",
        "Approval actions require a trusted-host session cookie"
      );
    }
    if (!credentials.csrfToken) {
      throw new TrustedHostSessionError(
        "TrustedHostCsrfRequired",
        "Approval actions require the trusted-host CSRF token"
      );
    }

    const sessionToken = this.verifyCookieValue(signedCookie);
    const tokenHash = sha256(sessionToken);
    const id = `trusted_session_${tokenHash.slice("sha256:".length)}`;
    const stored = this.db.get<TrustedHostSession>(TRUSTED_HOST_SESSION_KIND, id);
    if (!stored || !safeEqual(stored.data.sessionTokenHash, tokenHash)) {
      throw new TrustedHostSessionError(
        "TrustedHostSessionInvalid",
        "The trusted-host session is invalid"
      );
    }

    const session = stored.data;
    if (session.origin !== origin || session.status !== "active") {
      throw new TrustedHostSessionError(
        "TrustedHostSessionInvalid",
        "The trusted-host session is no longer active for this origin"
      );
    }
    if (Date.parse(session.expiresAt) <= this.now().getTime()) {
      this.db.put(
        TRUSTED_HOST_SESSION_KIND,
        session.id,
        { ...session, status: "expired" },
        { status: "expired" }
      );
      throw new TrustedHostSessionError(
        "TrustedHostSessionExpired",
        "The trusted-host session has expired"
      );
    }
    if (!safeEqual(session.csrfTokenHash, sha256(credentials.csrfToken))) {
      throw new TrustedHostSessionError(
        "TrustedHostCsrfInvalid",
        "The trusted-host CSRF token is invalid"
      );
    }
    return session;
  }

  private requireAllowedOrigin(originHeader: string | undefined, secFetchSite: string | undefined): string {
    if (secFetchSite?.trim().toLowerCase() === "cross-site") {
      throw new TrustedHostSessionError(
        "TrustedHostCrossSiteRejected",
        "Cross-site trusted-host requests are not allowed"
      );
    }
    const rawOrigin = originHeader?.trim();
    if (!rawOrigin || rawOrigin.toLowerCase() === "null") {
      throw new TrustedHostSessionError(
        "TrustedHostOriginRequired",
        "A concrete trusted Host Origin is required"
      );
    }

    let origin: string;
    try {
      const parsed = new URL(rawOrigin);
      origin = parsed.origin;
      if (rawOrigin !== origin) throw new Error("Origin must not include a path");
    } catch {
      throw new TrustedHostSessionError(
        "TrustedHostOriginInvalid",
        "The trusted Host Origin is invalid"
      );
    }
    if (!this.allowedOrigins.has(origin)) {
      throw new TrustedHostSessionError(
        "TrustedHostOriginForbidden",
        "This Origin is not configured as a Morph trusted Host"
      );
    }
    return origin;
  }

  private signCookieValue(sessionToken: string): string {
    const payload = `v1.${sessionToken}`;
    return `${payload}.${createHmac("sha256", this.signingSecret).update(payload).digest("base64url")}`;
  }

  private verifyCookieValue(value: string): string {
    const parts = value.split(".");
    if (parts.length !== 3 || parts[0] !== "v1" || !parts[1] || !parts[2]) {
      throw new TrustedHostSessionError(
        "TrustedHostSessionInvalid",
        "The trusted-host session cookie is malformed"
      );
    }
    const payload = `${parts[0]}.${parts[1]}`;
    const expected = createHmac("sha256", this.signingSecret).update(payload).digest("base64url");
    if (!safeEqual(expected, parts[2])) {
      throw new TrustedHostSessionError(
        "TrustedHostSessionInvalid",
        "The trusted-host session signature is invalid"
      );
    }
    return parts[1];
  }
}

function readConfiguredOrigins(value: string | undefined): string[] {
  if (!value?.trim()) return DEFAULT_TRUSTED_HOST_ORIGINS;
  const origins = value.split(",").map((item) => item.trim()).filter(Boolean);
  if (origins.length === 0) throw new Error("MORPH_TRUSTED_HOST_ORIGINS must contain at least one Origin");
  return origins;
}

function resolveSigningSecret(option: string | undefined): string {
  const configured = option?.trim() || process.env.MORPH_TRUSTED_HOST_SESSION_SECRET?.trim();
  if (!configured) return randomBytes(32).toString("base64url");
  if (configured.length < 32) {
    throw new Error("MORPH_TRUSTED_HOST_SESSION_SECRET must contain at least 32 characters");
  }
  return configured;
}

function normalizeConfiguredOrigin(value: string): string {
  const parsed = new URL(value);
  if (parsed.origin !== value) {
    throw new Error(`Trusted Host Origin must be an exact origin without a path: ${value}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Trusted Host Origin must use http or https: ${value}`);
  }
  return parsed.origin;
}

function readBoolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === "") return fallback;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error("MORPH_TRUSTED_HOST_COOKIE_SECURE must be true or false");
}

function readTtlSeconds(value: string | undefined): number {
  if (!value) return 300;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 30 || parsed > 3_600) {
    throw new Error("MORPH_TRUSTED_HOST_SESSION_TTL_SECONDS must be an integer from 30 to 3600");
  }
  return parsed;
}

function readCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0 || part.slice(0, separator).trim() !== name) continue;
    const value = part.slice(separator + 1).trim();
    return value || undefined;
  }
  return undefined;
}

function serializeCookie(value: string, expiresAt: Date, ttlSeconds: number, secure: boolean): string {
  return [
    `${TRUSTED_HOST_COOKIE_NAME}=${value}`,
    // The approval cookie is never sent to Experience bundle/action routes or
    // unrelated APIs; only task-owned trusted approval endpoints can receive it.
    "Path=/api/v1/tasks/",
    "HttpOnly",
    "SameSite=Strict",
    `Max-Age=${ttlSeconds}`,
    `Expires=${expiresAt.toUTCString()}`,
    ...(secure ? ["Secure"] : [])
  ].join("; ");
}

function safeEqual(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && timingSafeEqual(leftBuffer, rightBuffer);
}

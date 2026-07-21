import { sha256 } from "../lib/hash.js";
import type { RiskClass, VerificationStatus } from "../../shared/contracts.js";

export type AgentEvidenceStrength = "strong" | "medium" | "weak";

/**
 * An immutable, content-addressed capability binding. Verification-only locks
 * are available to Morph's verifier but must never be projected to the Agent's
 * callable catalog.
 */
export interface AgentCapabilityLock {
  readonly semanticId: string;
  readonly version: string;
  readonly definitionId: string;
  readonly packageId: string;
  readonly releaseId: string;
  readonly contractHash: string;
  readonly packageDigest: string;
  readonly risk: RiskClass;
  readonly maxCalls: number;
  readonly exposure: "agent" | "verification_only";
}

export interface AgentExecutionBudgets {
  readonly maxSteps: number;
  readonly maxCalls: number;
  readonly maxWriteCalls: number;
  readonly maxDenials: number;
  readonly maxDurationMs: number;
}

/**
 * The authority boundary for one external Agent task. The Agent can propose
 * work only against these exact locks; it cannot expand or revise the contract.
 */
export interface AgentExecutionContract {
  readonly id: string;
  readonly taskId: string;
  readonly revision: number;
  readonly mode: "agent";
  readonly status: "active" | "superseded";
  readonly goal: string;
  readonly input: Readonly<Record<string, unknown>>;
  readonly constraints: Readonly<Record<string, unknown>>;
  readonly capabilityLock: readonly AgentCapabilityLock[];
  readonly budgets: AgentExecutionBudgets;
  readonly outputSchema: Readonly<Record<string, unknown>>;
  readonly successAssertions: readonly string[];
  readonly minimumEvidenceStrength: AgentEvidenceStrength;
  readonly createdAt: string;
  readonly contractHash: string;
}

export type AgentExecutionContractDraft = Omit<AgentExecutionContract, "mode" | "contractHash">;

export class AgentContractError extends Error {
  readonly code = "InvalidAgentExecutionContract";

  constructor(message: string) {
    super(message);
    this.name = "AgentContractError";
  }
}

export function createAgentExecutionContract(draft: AgentExecutionContractDraft): AgentExecutionContract {
  const unsigned = {
    ...draft,
    mode: "agent" as const
  };
  validateUnsignedContract(unsigned);
  const contract = {
    ...unsigned,
    contractHash: sha256(unsigned)
  };
  return deepFreeze(contract);
}

export function computeAgentExecutionContractHash(
  contract: Omit<AgentExecutionContract, "contractHash">
): string {
  return sha256(contract);
}

export function assertAgentExecutionContractIntegrity(
  contract: AgentExecutionContract
): AgentExecutionContract {
  const { contractHash, ...unsigned } = contract;
  validateUnsignedContract(unsigned);
  if (contractHash !== computeAgentExecutionContractHash(unsigned)) {
    throw new AgentContractError("Agent execution contract hash does not match its immutable content");
  }
  return contract;
}

export interface PlannerCapability {
  readonly capabilityRef: string;
  readonly semanticId: string;
  readonly version: string;
  readonly definitionId: string;
  readonly packageId: string;
  readonly releaseId: string;
  readonly contractHash: string;
  readonly packageDigest: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly outputSchema: Readonly<Record<string, unknown>>;
  readonly risk: RiskClass;
  readonly maxCalls: number;
}

export interface PlannerCatalogProjection {
  readonly taskId: string;
  readonly contractId: string;
  readonly contractRevision: number;
  readonly contractHash: string;
  readonly capabilities: readonly PlannerCapability[];
}

interface DecisionBase {
  readonly idempotencyKey: string;
  readonly decisionSequence: number;
  readonly contractRevision: number;
  readonly contractHash: string;
}

export type AgentDecision =
  | (DecisionBase & {
      readonly kind: "action_proposal";
      readonly capabilityRef: string;
      readonly input: Readonly<Record<string, unknown>>;
      /** A bounded user-facing explanation, never hidden chain-of-thought. */
      readonly rationaleSummary?: string;
    })
  | (DecisionBase & {
      readonly kind: "input_request";
      readonly title: string;
      readonly fields: readonly {
        readonly name: string;
        readonly schema: Readonly<Record<string, unknown>>;
      }[];
    })
  | (DecisionBase & {
      readonly kind: "connection_request";
      readonly connectionType: string;
      readonly reason: string;
    })
  | (DecisionBase & {
      readonly kind: "handoff_request";
      readonly reason: string;
    })
  | (DecisionBase & {
      readonly kind: "completion_proposal";
      readonly output: Readonly<Record<string, unknown>>;
      readonly assertionEvidence: readonly {
        readonly assertion: string;
        readonly observationRefs: readonly string[];
      }[];
    });

export type AgentDecisionKind = AgentDecision["kind"];

export interface AgentDecisionCheckpoint {
  readonly id: string;
  readonly taskId: string;
  readonly decisionSequence: number;
  readonly idempotencyKey: string;
  readonly idempotencyHash: string;
  readonly decisionHash: string;
  readonly checkpointHash: string;
  readonly kind: AgentDecisionKind;
  readonly status:
    | "accepted"
    | "rejected"
    | "waiting_for_approval"
    | "waiting_for_input"
    | "waiting_for_connection"
    | "executing"
    | "completed";
  readonly actionIntentId?: string;
  readonly approvalId?: string;
  readonly observationRefs: readonly string[];
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AgentRuntimeState {
  readonly taskId: string;
  readonly contractId: string;
  readonly contractRevision: number;
  readonly status:
    | "waiting_for_proposal"
    | "running"
    | "waiting_for_approval"
    | "waiting_for_input"
    | "waiting_for_connection"
    | "verifying"
    | "stopped";
  readonly lastDecisionSequence: number;
  readonly stepCount: number;
  readonly callCount: number;
  readonly writeCallCount: number;
  readonly denialCount: number;
  readonly pendingDecisionId?: string;
  readonly startedAt: string;
  readonly updatedAt: string;
}

export type AgentObservationType =
  | "read_result"
  | "action_verified"
  | "action_failed"
  | "approval_rejected"
  | "policy_denied"
  | "input_supplied"
  | "connection_ready"
  | "task_completed";

export interface AgentObservation {
  readonly id: string;
  readonly taskId: string;
  readonly sequence: number;
  readonly decisionId?: string;
  readonly type: AgentObservationType;
  /** Redacted, bounded data safe to return across the Agent boundary. */
  readonly data: Readonly<Record<string, unknown>>;
  readonly provenance: {
    readonly trust: "morph_verified" | "provider_observed" | "policy" | "trusted_user";
    readonly invocationId?: string;
    readonly evidenceRefs: readonly string[];
  };
  readonly createdAt: string;
  readonly observationHash: string;
}

export interface ProposalReceipt {
  readonly decisionId: string;
  readonly taskId: string;
  readonly status: AgentDecisionCheckpoint["status"];
  readonly checkpointHash: string;
  readonly observationRefs?: readonly string[];
}

export interface AgentTaskEvent<T = unknown> {
  readonly sequence: number;
  readonly cursor: string;
  readonly type: string;
  readonly payload: T;
  readonly createdAt: string;
}

export interface AgentReceiptSummary {
  readonly taskId: string;
  readonly outcomeStatus: VerificationStatus;
  readonly summary: string;
  readonly receiptId?: string;
  readonly integrity?: string;
}

export interface AgentTrustedSurface {
  readonly taskId: string;
  readonly surface: "approval";
  readonly status: "ready" | "not_ready";
  /** Relative trusted-host URL. Agent credentials must never be appended. */
  readonly url: string;
}

export interface CreateAgentTaskRequest {
  /**
   * Task-creation idempotency key scoped to the authenticated bootstrap
   * principal. Reuse is valid only with the same complete creation request.
   */
  readonly idempotencyKey?: string;
  readonly goal: string;
  readonly input?: Readonly<Record<string, unknown>>;
  readonly constraints?: Readonly<Record<string, unknown>>;
  readonly capabilityAllowlist: readonly string[];
  readonly budgets?: Partial<AgentExecutionBudgets>;
  readonly outputSchema?: Readonly<Record<string, unknown>>;
  readonly successAssertions?: readonly string[];
  readonly minimumEvidenceStrength?: AgentEvidenceStrength;
}

export interface CreateAgentTaskResponse {
  readonly taskId: string;
  readonly taskToken: string;
  readonly expiresAt: string;
}

export type AgentTaskTokenScope =
  | "contract:read"
  | "catalog:read"
  | "events:read"
  | "decision:write"
  | "receipt:read";

export const ALL_AGENT_TASK_TOKEN_SCOPES = [
  "contract:read",
  "catalog:read",
  "events:read",
  "decision:write",
  "receipt:read"
] as const satisfies readonly AgentTaskTokenScope[];

export interface AgentTaskTokenClaims {
  readonly agentId: string;
  readonly workspaceId: string;
  readonly taskId: string;
  readonly contractId: string;
  readonly contractRevision: number;
  readonly scopes: readonly AgentTaskTokenScope[];
  /** NumericDate values in whole seconds. */
  readonly iat: number;
  readonly exp: number;
  readonly jti: string;
}

function validateUnsignedContract(contract: Omit<AgentExecutionContract, "contractHash">): void {
  requireNonEmpty(contract.id, "id");
  requireNonEmpty(contract.taskId, "taskId");
  requirePositiveInteger(contract.revision, "revision");
  if (contract.mode !== "agent") throw new AgentContractError("mode must be agent");
  if (contract.status !== "active" && contract.status !== "superseded") {
    throw new AgentContractError("status must be active or superseded");
  }
  requireNonEmpty(contract.goal, "goal");
  requirePlainObject(contract.input, "input");
  requirePlainObject(contract.constraints, "constraints");
  requirePlainObject(contract.outputSchema, "outputSchema");
  if (!Array.isArray(contract.capabilityLock) || contract.capabilityLock.length === 0) {
    throw new AgentContractError("capabilityLock must contain at least one immutable binding");
  }
  const semanticBindings = new Set<string>();
  for (const lock of contract.capabilityLock) {
    requireNonEmpty(lock.semanticId, "capabilityLock.semanticId");
    requireNonEmpty(lock.version, "capabilityLock.version");
    requireNonEmpty(lock.definitionId, "capabilityLock.definitionId");
    requireNonEmpty(lock.packageId, "capabilityLock.packageId");
    requireNonEmpty(lock.releaseId, "capabilityLock.releaseId");
    requireHash(lock.contractHash, "capabilityLock.contractHash");
    requireHash(lock.packageDigest, "capabilityLock.packageDigest");
    requirePositiveInteger(lock.maxCalls, "capabilityLock.maxCalls");
    if (lock.exposure !== "agent" && lock.exposure !== "verification_only") {
      throw new AgentContractError("capabilityLock.exposure is invalid");
    }
    const bindingKey = `${lock.semanticId}@${lock.version}:${lock.exposure}`;
    if (semanticBindings.has(bindingKey)) {
      throw new AgentContractError(`capabilityLock contains duplicate binding ${bindingKey}`);
    }
    semanticBindings.add(bindingKey);
  }
  requirePositiveInteger(contract.budgets.maxSteps, "budgets.maxSteps");
  requirePositiveInteger(contract.budgets.maxCalls, "budgets.maxCalls");
  requireNonNegativeInteger(contract.budgets.maxWriteCalls, "budgets.maxWriteCalls");
  requireNonNegativeInteger(contract.budgets.maxDenials, "budgets.maxDenials");
  requirePositiveInteger(contract.budgets.maxDurationMs, "budgets.maxDurationMs");
  if (contract.budgets.maxWriteCalls > contract.budgets.maxCalls) {
    throw new AgentContractError("budgets.maxWriteCalls cannot exceed budgets.maxCalls");
  }
  if (!Array.isArray(contract.successAssertions) || contract.successAssertions.length === 0) {
    throw new AgentContractError("successAssertions must contain at least one assertion");
  }
  for (const assertion of contract.successAssertions) requireNonEmpty(assertion, "successAssertions[]");
  if (!(["strong", "medium", "weak"] as const).includes(contract.minimumEvidenceStrength)) {
    throw new AgentContractError("minimumEvidenceStrength is invalid");
  }
  if (!Number.isFinite(Date.parse(contract.createdAt))) {
    throw new AgentContractError("createdAt must be an ISO-compatible timestamp");
  }
}

function requireNonEmpty(value: string, field: string): void {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new AgentContractError(`${field} must be a non-empty string`);
  }
}

function requireHash(value: string, field: string): void {
  if (!/^sha256:[a-f0-9]{64}$/.test(value)) {
    throw new AgentContractError(`${field} must be a sha256 content hash`);
  }
}

function requirePositiveInteger(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new AgentContractError(`${field} must be a positive integer`);
  }
}

function requireNonNegativeInteger(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new AgentContractError(`${field} must be a non-negative integer`);
  }
}

function requirePlainObject(value: unknown, field: string): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new AgentContractError(`${field} must be a JSON object`);
  }
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const item of Object.values(value as Record<string, unknown>)) deepFreeze(item);
    Object.freeze(value);
  }
  return value;
}

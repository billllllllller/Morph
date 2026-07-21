import type {
  ApprovalRequest,
  ControllerStatus,
  RiskClass,
  Task,
  VerificationStatus,
  WorkflowNode
} from "../../shared/contracts.js";

export interface RuntimeCapabilityLockEntry {
  semanticId: string;
  definitionId: string;
  packageId: string;
  releaseId: string;
  contractHash: string;
  packageDigest: string;
  version?: string;
  risk?: RiskClass;
  /** Agent-visible actions must never expose verifier-only capabilities. */
  exposure?: "agent" | "verification_only";
  /** Optional contract-local ceiling for provider calls using this lock. */
  maxCalls?: number;
}

/**
 * The integrity-checked fields the Runtime Action Authority needs. Agent
 * contracts may add goals, budgets and output assertions without creating a
 * second provider execution path.
 */
export interface RuntimeExecutionContract {
  id: string;
  revision: number;
  mode: "workflow" | "agent";
  taskId: string;
  status: "active" | "superseded";
  capabilityLock: readonly RuntimeCapabilityLockEntry[];
  contractHash: string;
  createdAt: string;
}

export interface ExecutionContract extends RuntimeExecutionContract {
  mode: "workflow";
  releaseBundleId: string;
  releaseBundleHash: string;
  workflowPackageId: string;
  workflowPackageHash: string;
  goal: string;
  constraints: Record<string, unknown>;
  input: Record<string, unknown>;
  nodes: WorkflowNode[];
  capabilityLock: readonly RuntimeCapabilityLockEntry[];
  outputSchema: Record<string, unknown>;
  successAssertions: string[];
}

export type NodeRunStatus =
  | "pending"
  | "running"
  | "waiting_for_approval"
  | "succeeded"
  | "verified"
  | "failed"
  | "unknown"
  | "skipped";

export interface WorkflowNodeRun {
  id: string;
  taskId: string;
  contractId: string;
  contractRevision: number;
  nodeId: string;
  nodeKind: string;
  status: NodeRunStatus;
  input?: Record<string, unknown>;
  output?: unknown;
  actionIntentId?: string;
  invocationId?: string;
  updatedAt: string;
}

export type ActionSource =
  | { kind: "workflow_node"; nodeId: string }
  | { kind: "agent_decision"; decisionId: string };

export type ActionCompletionPolicy = "stop_task" | "return_control";

export interface ActionIntent {
  id: string;
  taskId: string;
  source: ActionSource;
  contractId: string;
  contractRevision: number;
  contractHash: string;
  capabilityRef: string;
  canonicalInput: Record<string, unknown>;
  expectedEffect: Record<string, unknown>;
  rationaleSummary: string;
  retryPolicy: { retryClass: "never" | "transient_read_only"; maxAttempts: number };
  idempotencyKey: string;
  requestHash: string;
  completionPolicy: ActionCompletionPolicy;
  actionHash: string;
  status: "pending_approval" | "permitted" | "succeeded" | "rejected" | "failed" | "unknown";
  createdAt: string;
}

export interface VerificationPlanSnapshot {
  id: string;
  taskId: string;
  contractId: string;
  contractRevision: number;
  contractHash: string;
  writeCapabilityRef: string;
  readCapabilityRef: string;
  readCapabilityDefinitionId: string;
  readCapabilityContractHash: string;
  readCapabilityPackageId: string;
  readCapabilityPackageDigest: string;
  readCapabilityReleaseId: string;
  readConnectionRef: string;
  readTargetAccountRef: string;
  readRequiredScopes: string[];
  assertion: string;
  minimumEvidenceStrength: "strong";
  planHash: string;
  createdAt: string;
}

interface ResolvedInvocationSnapshotBase {
  id: string;
  taskId: string;
  snapshotHash: string;
  contractId: string;
  contractRevision: number;
  contractHash: string;
  canonicalInputHash: string;
  capabilityDefinitionId: string;
  capabilityDefinitionVersion: string;
  releaseId: string;
  packageDigest: string;
  implementationId: string;
  implementationVersion: string;
  provider: string;
  connectionRef: string;
  targetAccountRef: string;
  requiredScopes: string[];
  policySnapshotHash: string;
  expiresAt: string;
  status: "active" | "used" | "invalidated";
}

export interface ResolvedActionSnapshot extends ResolvedInvocationSnapshotBase {
  kind: "action";
  actionIntentId: string;
  actionHash: string;
  effectiveRisk: "reversible_write" | "irreversible_write" | "read" | "local_transform";
  effectPreview: Record<string, unknown>;
  previewHash: string;
  verificationPlanRef: string;
  verificationPlanHash: string;
}

export interface ResolvedReadSnapshot extends ResolvedInvocationSnapshotBase {
  kind: "read";
  actionIntentId: string;
  actionHash: string;
  effectiveRisk: "read";
}

export interface ResolvedVerificationSnapshot extends ResolvedInvocationSnapshotBase {
  kind: "verification";
  verificationIntentId: string;
  verificationIntentHash: string;
  effectiveRisk: "read";
  verificationPlanRef: string;
  verificationPlanHash: string;
}

export type ResolvedInvocationSnapshot =
  | ResolvedActionSnapshot
  | ResolvedReadSnapshot
  | ResolvedVerificationSnapshot;

interface ExecutionPermitBase {
  id: string;
  taskId: string;
  contractId: string;
  contractRevision: number;
  contractHash: string;
  resolvedInvocationSnapshotId: string;
  resolvedInvocationSnapshotHash: string;
  canonicalInputHash: string;
  capabilityDefinitionId: string;
  capabilityDefinitionVersion: string;
  releaseId: string;
  packageDigest: string;
  implementationId: string;
  implementationVersion: string;
  connectionRef: string;
  targetAccountRef: string;
  requiredScopes: string[];
  attempt: number;
  idempotencyKey: string;
  expiresAt: string;
  status: "issued" | "claimed" | "consumed" | "revoked" | "reconcile_required";
  signature: string;
}

export interface ActionExecutionPermit extends ExecutionPermitBase {
  kind: "action";
  actionIntentId: string;
  actionHash: string;
  approvalRef: string;
  verificationPlanHash: string;
}

export interface ReadExecutionPermit extends ExecutionPermitBase {
  kind: "read";
  actionIntentId: string;
  actionHash: string;
}

export interface VerificationExecutionPermit extends ExecutionPermitBase {
  kind: "verification";
  verificationIntentId: string;
  verificationIntentHash: string;
  verificationRunScope: "action" | "task";
  parentExecutionPermitId: string;
  verificationPlanRef: string;
  verificationPlanHash: string;
}

export type ExecutionPermit =
  | ActionExecutionPermit
  | ReadExecutionPermit
  | VerificationExecutionPermit;

export interface Invocation {
  id: string;
  taskId: string;
  permitId: string;
  kind: "action" | "read" | "verification";
  capabilityRef: string;
  canonicalInput: Record<string, unknown>;
  status: "running" | "succeeded" | "failed" | "unknown";
  output?: unknown;
  error?: { code: string; message: string };
  startedAt: string;
  completedAt?: string;
}

export interface VerificationIntent {
  id: string;
  taskId: string;
  intentHash: string;
  contractId: string;
  contractRevision: number;
  contractHash: string;
  planRef: string;
  planHash: string;
  scope: "action";
  parentExecutionPermitId: string;
  capabilityRef: string;
  canonicalInput: Record<string, unknown>;
  createdAt: string;
}

export interface VerificationRun {
  id: string;
  taskId: string;
  scope: "action" | "task";
  verificationIntentId: string;
  parentInvocationId: string;
  readbackInvocationId: string;
  status: "verified" | "failed" | "unknown";
  assertionResults: Array<{ assertion: string; passed: boolean; detail: string }>;
  evidenceIds: string[];
  createdAt: string;
}

export interface RuntimeEvidence {
  id: string;
  taskId: string;
  verificationRunId: string;
  label: string;
  value: unknown;
  strength: "strong" | "medium" | "weak";
  createdAt: string;
}

export interface RuntimeBudgetLedger {
  id: string;
  taskId: string;
  actionCalls: number;
  verificationCalls: number;
  updatedAt: string;
}

export interface ApprovalPresenceChallenge {
  id: string;
  taskId: string;
  approvalId: string;
  snapshotId: string;
  snapshotHash: string;
  previewHash: string;
  tokenHash: string;
  status: "issued" | "consumed" | "invalidated";
  expiresAt: string;
  createdAt: string;
}

export interface DemoCalendarEvent {
  id: string;
  calendarId: string;
  title: string;
  start: string;
  end: string;
  location?: string;
  notes?: string;
  createdAt: string;
  updatedAt: string;
}

export interface RuntimeTaskProjection {
  controllerStatus: ControllerStatus;
  outcomeStatus: VerificationStatus;
}

export interface SubmitRuntimeActionInput {
  taskId: string;
  source: ActionSource;
  capabilityRef: string;
  canonicalInput: Record<string, unknown>;
  rationaleSummary: string;
  idempotencyKey: string;
  completionPolicy: ActionCompletionPolicy;
}

export type RuntimeActionSubmission =
  | {
      kind: "approval_required";
      task: Task;
      action: ActionIntent;
      approval: ApprovalRequest;
    }
  | {
      kind: "read_completed";
      task: Task;
      action: ActionIntent;
      permit: ReadExecutionPermit;
      invocation: Invocation;
      output: unknown;
    };

export interface RuntimeActionOutcome {
  task: Task;
  action: ActionIntent;
  approval?: ApprovalRequest;
  invocations: Invocation[];
  verificationRuns: VerificationRun[];
  evidence: RuntimeEvidence[];
}

export interface CompleteTaskWithReceiptInput {
  summary: string;
  actionIntentIds: string[];
  /** Additional content hashes bound by a higher-level completion verifier. */
  artifactHashes?: Record<string, string>;
}

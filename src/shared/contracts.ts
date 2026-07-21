export type RiskClass = "read" | "local_transform" | "reversible_write" | "irreversible_write";
export type VerificationStatus =
  | "pending"
  | "verified"
  | "partially_verified"
  | "unverified"
  | "failed"
  | "unknown"
  | "cancelled";

export interface CapabilitySource {
  id: string;
  name: string;
  sourceType: "openapi" | "har" | "manual";
  rawContent: string;
  sanitizedContent: string;
  status: "draft" | "sanitized" | "generated";
  authorizationBasis: string;
  createdAt: string;
}

export interface CapabilityDefinition {
  id: string;
  semanticId: string;
  version: string;
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  risk: RiskClass;
  approvalPolicy: "none" | "preview_and_confirm";
  auth: { connectionType: string; requiredScopes: string[] };
  verification: { strategy: string; capabilityRef?: string };
  sourceId: string;
  status: "candidate" | "published" | "deprecated";
  contractHash: string;
}

export interface CapabilityPackage {
  id: string;
  version: string;
  definitionId: string;
  provider: string;
  implementation: {
    id: string;
    kind: "official_api" | "observed_api" | "browser" | "demo";
    entry: string;
    retryClass: "never" | "transient_read_only";
    maxAttempts: number;
  };
  fixtures: Record<string, unknown>;
  packageDigest: string;
  status: "built" | "validated" | "published" | "revoked";
}

export interface ValidationRun {
  id: string;
  packageId: string;
  status: "running" | "passed" | "failed";
  checks: Array<{ name: string; status: "passed" | "failed"; detail: string }>;
  attestationId?: string;
  createdAt: string;
}

export interface ValidationAttestation {
  id: string;
  packageId: string;
  packageDigest: string;
  validationRunId: string;
  result: "passed";
  evidenceHash: string;
  signature: string;
  createdAt: string;
}

export interface CapabilityRelease {
  id: string;
  definitionId: string;
  packageId: string;
  attestationId: string;
  environment: "demo";
  scope: "private";
  status: "active" | "paused" | "disabled";
  createdAt: string;
}

export interface RegistryEntry {
  definition: CapabilityDefinition;
  package: CapabilityPackage;
  release: CapabilityRelease;
  health: "healthy" | "degraded" | "disabled";
}

export type WorkflowNodeKind =
  | "transform"
  | "capability"
  | "user_input"
  | "approval"
  | "verification"
  | "result";

export interface WorkflowNode {
  id: string;
  kind: WorkflowNodeKind;
  name: string;
  dependsOn: string[];
  capabilityRef?: string;
  inputBindings?: Record<string, string>;
  config?: Record<string, unknown>;
}

export interface WorkflowPackage {
  id: string;
  projectId: string;
  name: string;
  version: string;
  description: string;
  inputSchema: Record<string, unknown>;
  outputSchema: Record<string, unknown>;
  nodes: WorkflowNode[];
  capabilityLock: Array<{
    semanticId: string;
    definitionId: string;
    packageId: string;
    releaseId: string;
    contractHash: string;
    packageDigest: string;
  }>;
  successAssertions: string[];
  packageHash: string;
}

export interface WorkflowProject {
  id: string;
  name: string;
  brief: string;
  status: "draft" | "generated" | "tested" | "published";
  workflowPackageId?: string;
  experienceArtifactId?: string;
  releaseBundleId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface InteractionContract {
  id: string;
  workflowPackageHash: string;
  views: Record<string, { schema: Record<string, unknown> }>;
  actions: Record<string, { inputSchema: Record<string, unknown>; allowedStates: string[] }>;
  trustedSlots: string[];
  contractHash: string;
}

export interface ExperienceBundle {
  id: string;
  artifactId: string;
  mediaType: "text/html";
  content: string;
  contentHash: string;
  createdAt: string;
}

export interface ExperienceArtifact {
  id: string;
  name: string;
  version: string;
  workflowPackageHash: string;
  interactionContractHash: string;
  runtimeSdkAbi: string;
  uiKind: "trip-planner" | "generic-workflow";
  bundleRef: string;
  bundleContentHash: string;
  bundleHash: string;
  status: "built" | "published";
}

export interface ExperienceActionPayload {
  goal: string;
  input: Record<string, unknown>;
  constraints: Record<string, unknown>;
}

export interface ExperienceActionRequest {
  releaseBundleId: string;
  actionId: string;
  requestId: string;
  payload: ExperienceActionPayload;
}

export type MorphExperienceMessage =
  | {
      channel: "morph-experience";
      protocol: "1";
      artifactId: string;
      type: "ready";
    }
  | {
      channel: "morph-experience";
      protocol: "1";
      artifactId: string;
      type: "action";
      requestId: string;
      actionId: "trip.submit" | "github.discover";
      payload: ExperienceActionPayload;
    };

export type MorphHostMessage =
  | {
      channel: "morph-host";
      protocol: "1";
      artifactId: string;
      type: "init" | "state";
      payload: Record<string, unknown>;
    }
  | {
      channel: "morph-host";
      protocol: "1";
      artifactId: string;
      type: "action-result";
      requestId: string;
      ok: boolean;
      payload?: Record<string, unknown>;
      error?: { code: string; message: string };
    };

export interface ReleaseBundle {
  id: string;
  projectId: string;
  workflowPackageId: string;
  workflowPackageHash: string;
  interactionContractId: string;
  interactionContractHash: string;
  experienceArtifactId: string;
  experienceArtifactHash: string;
  runtimeSdkAbi: string;
  releaseHash: string;
  status: "active" | "disabled";
  createdAt: string;
}

export type ControllerStatus =
  | "initializing"
  | "ready"
  | "running"
  | "waiting_for_input"
  | "waiting_for_connection"
  | "waiting_for_approval"
  | "verifying"
  | "stopped";

export interface Task {
  id: string;
  mode: "workflow" | "agent";
  releaseBundleId?: string;
  controllerStatus: ControllerStatus;
  outcomeStatus: VerificationStatus;
  stopReason?: string;
  input: Record<string, unknown>;
  context: Record<string, unknown>;
  currentNodeId?: string;
  contractId: string;
  contractRevision: number;
  contractHash: string;
  approvalIds: string[];
  receiptId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ApprovalRequest {
  id: string;
  taskId: string;
  snapshotId: string;
  snapshotHash: string;
  title: string;
  description: string;
  preview: Record<string, unknown>;
  previewHash: string;
  status: "pending" | "approved" | "rejected" | "invalidated";
  expiresAt: string;
  decidedAt?: string;
}

export interface Receipt {
  id: string;
  taskId: string;
  runtimeMode: "workflow" | "agent";
  outcomeStatus: VerificationStatus;
  summary: string;
  actionIntentIds: string[];
  approvalIds: string[];
  invocationIds: string[];
  evidence: Array<{ label: string; value: unknown; strength: "strong" | "medium" | "weak" }>;
  artifactHashes: Record<string, string>;
  integrity: string;
  createdAt: string;
}

export interface TaskEvent<T = unknown> {
  id: number;
  taskId: string;
  sequence: number;
  type: string;
  payload: T;
  createdAt: string;
}

export interface ApiError {
  error: { code: string; message: string; details?: unknown };
}

export interface AgentIntegrationDescriptor {
  configured: boolean;
  buildTimeAdapter: {
    interfaceVersion: "1.0";
    configured?: boolean;
    status?: "reserved" | "configured";
    runKinds: Array<"capability" | "workflow" | "experience" | "distillation">;
  };
  runtimeGateway: {
    interfaceVersion: "1.0";
    decisionKinds: Array<
      "action_proposal" | "input_request" | "connection_request" | "handoff_request" | "completion_proposal"
    >;
  };
}

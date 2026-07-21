import type {
  AgentIntegrationDescriptor,
  ApprovalRequest,
  CapabilityDefinition,
  CapabilityPackage,
  CapabilityRelease,
  CapabilitySource,
  ExperienceArtifact,
  InteractionContract,
  Receipt,
  RegistryEntry,
  ReleaseBundle,
  Task,
  TaskEvent,
  ValidationRun,
  WorkflowPackage,
  WorkflowProject
} from "@shared/contracts";
import {
  HttpMorphRuntimeClient,
  HttpMorphTrustedHostClient,
  type RuntimeTaskView
} from "@morph/runtime-sdk";

const API_ROOT = "/api/v1";
const browserFetch = globalThis.fetch.bind(globalThis);
const runtimeClient = new HttpMorphRuntimeClient({ baseUrl: API_ROOT, fetch: browserFetch });
const trustedHostClient = new HttpMorphTrustedHostClient({
  baseUrl: API_ROOT,
  fetch: browserFetch
});

export class ApiRequestError extends Error {
  readonly status: number;
  readonly details?: unknown;

  constructor(message: string, status: number, details?: unknown) {
    super(message);
    this.name = "ApiRequestError";
    this.status = status;
    this.details = details;
  }
}

type UnknownRecord = Record<string, unknown>;

function isRecord(value: unknown): value is UnknownRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

async function parseResponse(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return undefined;

  try {
    return JSON.parse(text) as unknown;
  } catch {
    return text;
  }
}

function errorMessage(payload: unknown, fallback: string): string {
  if (isRecord(payload)) {
    if (typeof payload.message === "string") return payload.message;
    if (isRecord(payload.error) && typeof payload.error.message === "string") {
      return payload.error.message;
    }
  }
  return fallback;
}

export async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`${API_ROOT}${path}`, {
    ...init,
    headers: {
      Accept: "application/json",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...init.headers
    }
  });
  const payload = await parseResponse(response);

  if (!response.ok) {
    throw new ApiRequestError(
      errorMessage(payload, `Request failed with status ${response.status}`),
      response.status,
      payload
    );
  }

  if (isRecord(payload) && "data" in payload && Object.keys(payload).length <= 3) {
    return payload.data as T;
  }
  return payload as T;
}

function collectionFrom<T>(payload: unknown, keys: string[]): T[] {
  if (Array.isArray(payload)) return payload as T[];
  if (!isRecord(payload)) return [];

  for (const key of keys) {
    const candidate = payload[key];
    if (Array.isArray(candidate)) return candidate as T[];
    if (isRecord(candidate) && Array.isArray(candidate.items)) return candidate.items as T[];
  }

  if (Array.isArray(payload.items)) return payload.items as T[];
  if (isRecord(payload.data)) return collectionFrom<T>(payload.data, keys);
  return [];
}

function objectFrom<T>(payload: unknown, keys: string[]): T {
  if (isRecord(payload)) {
    for (const key of keys) {
      if (isRecord(payload[key])) return payload[key] as T;
    }
    if (isRecord(payload.data)) return objectFrom<T>(payload.data, keys);
  }
  return payload as T;
}

function taskFrom(payload: unknown): RuntimeTaskDetail {
  if (isRecord(payload) && isRecord(payload.task)) {
    const task = payload.task as unknown as RuntimeTaskDetail;
    const singularApproval = isRecord(payload.approval)
      ? payload.approval as unknown as ApprovalRequest
      : undefined;
    const approvals = Array.isArray(payload.approvals)
      ? payload.approvals as ApprovalRequest[]
      : singularApproval
        ? [singularApproval]
        : task.approvals;
    const events = Array.isArray(payload.events) ? payload.events as TaskEvent[] : task.events;
    const receipt = isRecord(payload.receipt) ? payload.receipt as unknown as Receipt : task.receipt;
    const pendingApproval = isRecord(payload.pendingApproval)
      ? payload.pendingApproval as unknown as ApprovalRequest
      : singularApproval?.status === "pending"
        ? singularApproval
        : task.pendingApproval;
    return { ...task, approvals, events, receipt, pendingApproval };
  }
  if (isRecord(payload) && isRecord(payload.data)) return taskFrom(payload.data);
  return payload as RuntimeTaskDetail;
}

function taskViewFrom(view: RuntimeTaskView, events?: TaskEvent[]): RuntimeTaskDetail {
  return {
    ...view.task,
    approvals: view.approvals,
    pendingApproval: view.approvals.find((approval) => approval.status === "pending"),
    receipt: view.receipt,
    events
  };
}

export interface CapabilityGeneration {
  id: string;
  sourceId: string;
  status: "queued" | "running" | "needs_review" | "succeeded" | "failed";
  candidate?: CapabilityDefinition;
  definition?: CapabilityDefinition;
  package?: CapabilityPackage;
  definitions?: CapabilityDefinition[];
  packages?: CapabilityPackage[];
  diagnostics?: Array<{ level?: string; message: string }>;
  createdAt?: string;
}

export interface WorkflowProjectDetail extends WorkflowProject {
  workflowPackage?: WorkflowPackage;
  interactionContract?: InteractionContract;
  experienceArtifact?: ExperienceArtifact;
  testRun?: FactoryTestRun;
  releaseBundle?: ReleaseBundle;
  generation?: {
    id?: string;
    status?: string;
    summary?: string;
    changedFiles?: string[];
  };
}

export interface FactoryTestRun {
  id: string;
  status: "queued" | "running" | "passed" | "failed";
  checks?: Array<{ name: string; status: "passed" | "failed" | "running"; detail?: string }>;
  createdAt?: string;
}

export interface RuntimeTaskDetail extends Task {
  pendingApproval?: ApprovalRequest;
  approvals?: ApprovalRequest[];
  receipt?: Receipt;
  events?: TaskEvent[];
  releaseBundle?: ReleaseBundle;
}

export interface AgentIntegrationStatus extends AgentIntegrationDescriptor {
  message?: string;
  nextStep?: string;
  runtimeGateway: AgentIntegrationDescriptor["runtimeGateway"] & {
    transport?: string;
    eventDelivery?: string;
    auth?: {
      taskCreation?: string;
      taskRuntime?: string;
    };
    endpointBase?: string;
    approvalSurface?: string;
  };
  protocol?: {
    name?: string;
    version?: string;
    transport?: string;
  };
  authentication?: {
    scheme?: string;
    credentialType?: string;
    scope?: string;
    header?: string;
    taskScoped?: boolean;
    expiresInSeconds?: number;
  };
  runtime?: {
    basePath?: string;
    trustedHostPath?: string;
    taskIdPrefix?: string;
  };
  endpoints?: Array<{
    method: string;
    path: string;
    purpose?: string;
    auth?: string;
  }>;
  securityBoundary?: {
    agentCan?: string[];
    agentCannot?: string[];
    trustedHostOnly?: string[];
  };
}

export const capabilityApi = {
  async bootstrapDemo(): Promise<unknown> {
    return apiRequest("/demo/capabilities/bootstrap", { method: "POST" });
  },

  async listSources(): Promise<CapabilitySource[]> {
    const payload = await apiRequest<unknown>("/capability-sources");
    return collectionFrom<CapabilitySource>(payload, ["sources", "capabilitySources"]);
  },

  async createSource(input: {
    name: string;
    sourceType: "openapi" | "har" | "manual";
    rawContent: string;
    authorizationBasis: string;
  }): Promise<CapabilitySource> {
    const payload = await apiRequest<unknown>("/capability-sources", {
      method: "POST",
      body: JSON.stringify(input)
    });
    return objectFrom<CapabilitySource>(payload, ["source", "capabilitySource"]);
  },

  async sanitizeSource(sourceId: string): Promise<CapabilitySource> {
    const payload = await apiRequest<unknown>(`/capability-sources/${sourceId}/sanitize`, {
      method: "POST"
    });
    return objectFrom<CapabilitySource>(payload, ["source", "capabilitySource"]);
  },

  async generateSource(sourceId: string): Promise<CapabilityGeneration> {
    const payload = await apiRequest<unknown>(`/capability-sources/${sourceId}/generations`, {
      method: "POST"
    });
    return objectFrom<CapabilityGeneration>(payload, ["generation"]);
  },

  async getGeneration(generationId: string): Promise<CapabilityGeneration> {
    const payload = await apiRequest<unknown>(`/capability-generations/${generationId}`);
    return objectFrom<CapabilityGeneration>(payload, ["generation"]);
  },

  async reviewCandidate(candidateId: string): Promise<unknown> {
    return apiRequest(`/capability-candidates/${candidateId}/review`, { method: "POST" });
  },

  async buildCandidate(candidateId: string): Promise<CapabilityPackage> {
    const payload = await apiRequest<unknown>(`/capability-candidates/${candidateId}/build`, {
      method: "POST"
    });
    return objectFrom<CapabilityPackage>(payload, ["package", "capabilityPackage"]);
  },

  async runValidation(packageId: string): Promise<ValidationRun> {
    const payload = await apiRequest<unknown>(`/capability-packages/${packageId}/validation-runs`, {
      method: "POST"
    });
    return objectFrom<ValidationRun>(payload, ["validationRun", "run"]);
  },

  async getValidation(runId: string): Promise<ValidationRun> {
    const payload = await apiRequest<unknown>(`/capability-validation-runs/${runId}`);
    return objectFrom<ValidationRun>(payload, ["validationRun", "run"]);
  },

  async publishDefinition(definitionId: string): Promise<CapabilityDefinition> {
    const payload = await apiRequest<unknown>(`/capability-definitions/${definitionId}/publish`, {
      method: "POST"
    });
    return objectFrom<CapabilityDefinition>(payload, ["definition"]);
  },

  async publishPackage(packageId: string): Promise<CapabilityPackage> {
    const payload = await apiRequest<unknown>(`/capability-packages/${packageId}/publish`, {
      method: "POST"
    });
    return objectFrom<CapabilityPackage>(payload, ["package", "capabilityPackage"]);
  },

  async createRelease(input: {
    definitionId: string;
    packageId: string;
    attestationId: string;
  }): Promise<CapabilityRelease> {
    const payload = await apiRequest<unknown>("/capability-releases", {
      method: "POST",
      body: JSON.stringify({ ...input, environment: "demo", scope: "private" })
    });
    return objectFrom<CapabilityRelease>(payload, ["release"]);
  },

  async activateRelease(releaseId: string): Promise<CapabilityRelease> {
    const payload = await apiRequest<unknown>(`/capability-releases/${releaseId}/activate`, {
      method: "POST"
    });
    return objectFrom<CapabilityRelease>(payload, ["release"]);
  },

  async pauseRelease(releaseId: string): Promise<CapabilityRelease> {
    const payload = await apiRequest<unknown>(`/capability-releases/${releaseId}/pause`, {
      method: "POST"
    });
    return objectFrom<CapabilityRelease>(payload, ["release"]);
  },

  async listRegistry(): Promise<RegistryEntry[]> {
    const payload = await apiRequest<unknown>("/capability-registry");
    return collectionFrom<RegistryEntry>(payload, ["entries", "registry", "capabilities"]);
  }
};

export const workflowApi = {
  async listProjects(): Promise<WorkflowProject[]> {
    const payload = await apiRequest<unknown>("/workflow-projects");
    return collectionFrom<WorkflowProject>(payload, ["projects", "workflowProjects"]);
  },

  async createProject(input: { name: string; brief: string }): Promise<WorkflowProjectDetail> {
    const payload = await apiRequest<unknown>("/workflow-projects", {
      method: "POST",
      body: JSON.stringify(input)
    });
    return objectFrom<WorkflowProjectDetail>(payload, ["project", "workflowProject"]);
  },

  async getProject(projectId: string): Promise<WorkflowProjectDetail> {
    const payload = await apiRequest<unknown>(`/workflow-projects/${projectId}`);
    return objectFrom<WorkflowProjectDetail>(payload, ["project", "workflowProject"]);
  },

  async generate(projectId: string, instruction?: string): Promise<WorkflowProjectDetail> {
    const payload = await apiRequest<unknown>(`/workflow-projects/${projectId}/generate`, {
      method: "POST",
      body: JSON.stringify({ instruction })
    });
    return objectFrom<WorkflowProjectDetail>(payload, ["project", "workflowProject"]);
  },

  async runTests(projectId: string): Promise<FactoryTestRun> {
    const payload = await apiRequest<unknown>(`/workflow-projects/${projectId}/test`, {
      method: "POST"
    });
    return objectFrom<FactoryTestRun>(payload, ["testRun", "run"]);
  },

  async publish(projectId: string): Promise<WorkflowProjectDetail> {
    const payload = await apiRequest<unknown>(`/workflow-projects/${projectId}/publish`, {
      method: "POST"
    });
    return objectFrom<WorkflowProjectDetail>(payload, ["project", "workflowProject"]);
  },

  async listReleaseBundles(): Promise<ReleaseBundle[]> {
    const payload = await apiRequest<unknown>("/release-bundles");
    return collectionFrom<ReleaseBundle>(payload, ["releaseBundles", "bundles", "releases"]);
  }
};

export const taskApi = {
  async create(input: {
    goal: string;
    runtimePreference: "workflow" | "agent";
    releaseBundleId?: string;
    workflowId?: string;
    input: Record<string, unknown>;
    constraints?: Record<string, unknown>;
  }): Promise<RuntimeTaskDetail> {
    if (!input.releaseBundleId) {
      throw new ApiRequestError("Choose a ReleaseBundle before creating a workflow task.", 400);
    }
    return runtimeClient.createWorkflowTask({
      releaseBundleId: input.releaseBundleId,
      goal: input.goal,
      input: input.input,
      constraints: input.constraints
    }).then((view) => taskViewFrom(view));
  },

  async start(taskId: string): Promise<RuntimeTaskDetail> {
    const view = await runtimeClient.startTask(taskId);
    return taskViewFrom(view);
  },

  async get(taskId: string): Promise<RuntimeTaskDetail> {
    const view = await runtimeClient.getTask(taskId);
    return taskViewFrom(view);
  },

  async events(taskId: string, afterSequence = 0): Promise<TaskEvent[]> {
    return runtimeClient.listEvents(taskId, afterSequence);
  },

  async approvals(taskId: string): Promise<ApprovalRequest[]> {
    const view = await runtimeClient.getTask(taskId);
    return view.approvals;
  },

  async decideApproval(
    taskId: string,
    approval: ApprovalRequest,
    decision: "approve" | "reject"
  ): Promise<RuntimeTaskDetail> {
    const view = await trustedHostClient.decideApproval(taskId, approval, decision);
    return taskViewFrom(view);
  },

  async receipts(taskId: string): Promise<Receipt[]> {
    return runtimeClient.listReceipts(taskId);
  },

  async cancel(taskId: string): Promise<RuntimeTaskDetail> {
    const view = await runtimeClient.cancelTask(taskId);
    return taskViewFrom(view);
  }
};

export const integrationApi = {
  async getAgent(): Promise<AgentIntegrationStatus> {
    const payload = await apiRequest<unknown>("/integrations/agent");
    return objectFrom<AgentIntegrationStatus>(payload, ["integration", "agent"]);
  }
};

export function describeApiError(error: unknown): string {
  if (error instanceof ApiRequestError) return error.message;
  if (error instanceof Error) return error.message;
  return "The request could not be completed.";
}

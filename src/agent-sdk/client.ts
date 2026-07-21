import type {
  AgentDecision,
  AgentExecutionContract,
  AgentReceiptSummary,
  AgentTaskEvent,
  AgentTrustedSurface,
  CreateAgentTaskRequest,
  CreateAgentTaskResponse,
  PlannerCatalogProjection,
  ProposalReceipt
} from "../core/agent/contracts.js";

export type {
  AgentCapabilityLock,
  AgentDecision,
  AgentDecisionCheckpoint,
  AgentDecisionKind,
  AgentEvidenceStrength,
  AgentExecutionBudgets,
  AgentExecutionContract,
  AgentObservation,
  AgentObservationType,
  AgentReceiptSummary,
  AgentRuntimeState,
  AgentTaskEvent,
  AgentTaskTokenClaims,
  AgentTaskTokenScope,
  AgentTrustedSurface,
  CreateAgentTaskRequest,
  CreateAgentTaskResponse,
  PlannerCapability,
  PlannerCatalogProjection,
  ProposalReceipt
} from "../core/agent/contracts.js";

/**
 * Public runtime boundary for an existing Agent. This SDK never exposes
 * provider credentials, adapter handles, approval mutation, permits, or
 * verification controls. The Agent may only read its scoped task projection
 * and submit one structured decision at a time.
 */
export interface MorphAgentClient {
  createTask(request: CreateAgentTaskRequest): Promise<CreateAgentTaskResponse>;
  refreshTaskToken(taskId: string): Promise<CreateAgentTaskResponse>;
  getContract(taskId: string): Promise<AgentExecutionContract>;
  listCapabilities(taskId: string): Promise<PlannerCatalogProjection>;
  propose(taskId: string, decision: AgentDecision): Promise<ProposalReceipt>;
  listEvents(taskId: string, cursor?: string): Promise<{ events: AgentTaskEvent[]; nextCursor?: string }>;
  openTrustedSurface(taskId: string): Promise<AgentTrustedSurface>;
  getReceipt(taskId: string): Promise<AgentReceiptSummary>;
}

export interface HttpMorphAgentClientOptions {
  /** Defaults to /api/v1. */
  baseUrl?: string;
  /** Credential accepted only by POST /agent/tasks. */
  bootstrapToken?: string;
  /** @deprecated Compatibility alias for bootstrapToken and initial task token. */
  token?: string;
  /** Initial task grants for clients resuming already-created Agent tasks. */
  taskTokens?: Readonly<Record<string, string>>;
  fetch?: typeof globalThis.fetch;
}

export class MorphAgentApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown
  ) {
    super(message);
    this.name = "MorphAgentApiError";
  }
}

export class MorphAgentClientConfigurationError extends Error {
  readonly code = "MORPH_AGENT_CREDENTIAL_REQUIRED";

  constructor(message: string) {
    super(message);
    this.name = "MorphAgentClientConfigurationError";
  }
}

export class HttpMorphAgentClient implements MorphAgentClient {
  private readonly fetcher: typeof globalThis.fetch;
  private readonly baseUrl: string;
  private readonly taskTokens = new Map<string, string>();

  constructor(private readonly options: HttpMorphAgentClientOptions) {
    this.fetcher = options.fetch ?? globalThis.fetch.bind(globalThis);
    this.baseUrl = (options.baseUrl ?? "/api/v1").replace(/\/$/, "");
    for (const [taskId, token] of Object.entries(options.taskTokens ?? {})) {
      this.rememberTaskToken(taskId, token);
    }
  }

  async createTask(request: CreateAgentTaskRequest): Promise<CreateAgentTaskResponse> {
    const response = await this.request<CreateAgentTaskResponse>(
      "/agent/tasks",
      { method: "POST", body: JSON.stringify(request) },
      this.requireBootstrapToken()
    );
    validateTaskGrant(response);
    this.rememberTaskToken(response.taskId, response.taskToken);
    return response;
  }

  async refreshTaskToken(taskId: string): Promise<CreateAgentTaskResponse> {
    const response = await this.request<CreateAgentTaskResponse>(
      `/agent/tasks/${encodeURIComponent(taskId)}/token/refresh`,
      { method: "POST" },
      this.requireBootstrapToken()
    );
    validateTaskGrant(response);
    if (response.taskId !== taskId) {
      throw new MorphAgentApiError(
        502,
        "MORPH_AGENT_INVALID_TASK_GRANT",
        "Refreshed grant is bound to another task"
      );
    }
    this.rememberTaskToken(taskId, response.taskToken);
    return response;
  }

  getContract(taskId: string): Promise<AgentExecutionContract> {
    return this.taskRequest(taskId, `/agent/tasks/${encodeURIComponent(taskId)}/contract`);
  }

  listCapabilities(taskId: string): Promise<PlannerCatalogProjection> {
    return this.taskRequest(taskId, `/agent/tasks/${encodeURIComponent(taskId)}/catalog`);
  }

  propose(taskId: string, decision: AgentDecision): Promise<ProposalReceipt> {
    return this.taskRequest(taskId, `/agent/tasks/${encodeURIComponent(taskId)}/decisions`, {
      method: "POST",
      body: JSON.stringify(decision)
    });
  }

  listEvents(taskId: string, cursor?: string): Promise<{ events: AgentTaskEvent[]; nextCursor?: string }> {
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
    return this.taskRequest(taskId, `/agent/tasks/${encodeURIComponent(taskId)}/events${query}`);
  }

  openTrustedSurface(taskId: string): Promise<AgentTrustedSurface> {
    return this.taskRequest(
      taskId,
      `/agent/tasks/${encodeURIComponent(taskId)}/trusted-surfaces/approval/open`,
      { method: "POST" }
    );
  }

  getReceipt(taskId: string): Promise<AgentReceiptSummary> {
    return this.taskRequest(taskId, `/agent/tasks/${encodeURIComponent(taskId)}/receipt`);
  }

  /** Installs a task-scoped grant received out-of-band when resuming a task. */
  rememberTaskToken(taskId: string, token: string): void {
    if (!taskId.trim()) throw new MorphAgentClientConfigurationError("taskId must be non-empty");
    if (!token.trim() || token !== token.trim()) {
      throw new MorphAgentClientConfigurationError("Agent task token must be non-empty and trimmed");
    }
    this.taskTokens.set(taskId, token);
  }

  forgetTaskToken(taskId: string): void {
    this.taskTokens.delete(taskId);
  }

  private async taskRequest<T>(taskId: string, path: string, init: RequestInit = {}): Promise<T> {
    const taskToken = this.taskTokens.get(taskId) ?? this.options.token;
    if (!taskToken) {
      throw new MorphAgentClientConfigurationError(
        `No task-scoped Agent token is available for task ${taskId}`
      );
    }
    try {
      return await this.request(path, init, taskToken);
    } catch (error) {
      if (
        !(error instanceof MorphAgentApiError) ||
        error.status !== 401 ||
        error.code !== "AgentTaskTokenExpired" ||
        !(this.options.bootstrapToken ?? this.options.token)
      ) {
        throw error;
      }
      const refreshed = await this.refreshTaskToken(taskId);
      return this.request(path, init, refreshed.taskToken);
    }
  }

  private requireBootstrapToken(): string {
    const token = this.options.bootstrapToken ?? this.options.token;
    if (!token) {
      throw new MorphAgentClientConfigurationError(
        "A bootstrapToken is required to create an external Agent task"
      );
    }
    return token;
  }

  private async request<T>(path: string, init: RequestInit, bearer: string): Promise<T> {
    const response = await this.fetcher(`${this.baseUrl}${path}`, {
      ...init,
      headers: {
        accept: "application/json",
        authorization: `Bearer ${bearer}`,
        ...(init.body ? { "content-type": "application/json" } : {}),
        ...init.headers
      }
    });
    const payload = (await response.json().catch(() => undefined)) as
      | T
      | { error?: { code?: string; message?: string; details?: unknown } }
      | undefined;
    if (!response.ok) {
      const error = payload && typeof payload === "object" && "error" in payload ? payload.error : undefined;
      throw new MorphAgentApiError(
        response.status,
        error?.code ?? "MORPH_AGENT_API_ERROR",
        error?.message ?? `Morph Agent API returned ${response.status}`,
        error?.details
      );
    }
    return payload as T;
  }
}

function validateTaskGrant(grant: CreateAgentTaskResponse): void {
  if (!grant || typeof grant !== "object" ||
      typeof grant.taskId !== "string" || !grant.taskId ||
      typeof grant.taskToken !== "string" || !grant.taskToken ||
      typeof grant.expiresAt !== "string" || !Number.isFinite(Date.parse(grant.expiresAt))) {
    throw new MorphAgentApiError(
      502,
      "MORPH_AGENT_INVALID_TASK_GRANT",
      "Morph Agent API returned an invalid task token grant"
    );
  }
}

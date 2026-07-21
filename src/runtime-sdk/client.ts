import type { ApprovalRequest, Receipt, Task, TaskEvent } from "../shared/contracts.js";

/**
 * Safe client exposed to a generated Experience. It can create and observe a
 * task, but it cannot call provider capabilities, issue permits, decide an
 * approval, or mark an outcome verified.
 */
export interface CreateWorkflowTaskRequest {
  releaseBundleId: string;
  goal: string;
  input: Record<string, unknown>;
  constraints?: Record<string, unknown>;
}

export interface RuntimeTaskView {
  task: Task;
  approvals: ApprovalRequest[];
  receipt?: Receipt;
  contract?: Record<string, unknown>;
}

export interface MorphRuntimeClient {
  createWorkflowTask(request: CreateWorkflowTaskRequest): Promise<RuntimeTaskView>;
  startTask(taskId: string): Promise<RuntimeTaskView>;
  getTask(taskId: string): Promise<RuntimeTaskView>;
  listEvents(taskId: string, afterSequence?: number): Promise<TaskEvent[]>;
  listReceipts(taskId: string): Promise<Receipt[]>;
  cancelTask(taskId: string): Promise<RuntimeTaskView>;
  watchEvents(taskId: string, options?: WatchEventsOptions): AsyncIterable<TaskEvent>;
}

/**
 * Only the Morph-owned trusted host should instantiate this extension. A
 * generated Experience receives MorphRuntimeClient instead.
 */
export interface MorphTrustedHostClient extends MorphRuntimeClient {
  decideApproval(
    taskId: string,
    approval: Pick<ApprovalRequest, "id" | "snapshotId" | "snapshotHash" | "previewHash">,
    decision: "approve" | "reject"
  ): Promise<RuntimeTaskView>;
}

export interface WatchEventsOptions {
  afterSequence?: number;
  pollIntervalMs?: number;
  signal?: AbortSignal;
}

export interface HttpMorphRuntimeClientOptions {
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
}

export type HttpMorphTrustedHostClientOptions = HttpMorphRuntimeClientOptions;

export class MorphRuntimeApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown
  ) {
    super(message);
  }
}

export class HttpMorphRuntimeClient implements MorphRuntimeClient {
  protected readonly baseUrl: string;
  protected readonly fetcher: typeof globalThis.fetch;

  constructor(options: HttpMorphRuntimeClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? "/api/v1").replace(/\/$/, "");
    this.fetcher = options.fetch ?? globalThis.fetch.bind(globalThis);
  }

  async createWorkflowTask(request: CreateWorkflowTaskRequest): Promise<RuntimeTaskView> {
    const payload = await this.request<unknown>("/tasks", {
      method: "POST",
      body: JSON.stringify({ ...request, runtimePreference: "workflow", mode: "workflow" })
    });
    return normalizeTaskView(payload);
  }

  async startTask(taskId: string): Promise<RuntimeTaskView> {
    return normalizeTaskView(
      await this.request(`/tasks/${encodeURIComponent(taskId)}/start`, { method: "POST" })
    );
  }

  async getTask(taskId: string): Promise<RuntimeTaskView> {
    return normalizeTaskView(await this.request(`/tasks/${encodeURIComponent(taskId)}`));
  }

  async listEvents(taskId: string, afterSequence = 0): Promise<TaskEvent[]> {
    const payload = await this.request<unknown>(
      `/tasks/${encodeURIComponent(taskId)}/events?after=${encodeURIComponent(String(afterSequence))}`
    );
    return readCollection<TaskEvent>(payload, "events");
  }

  async listReceipts(taskId: string): Promise<Receipt[]> {
    const payload = await this.request<unknown>(`/tasks/${encodeURIComponent(taskId)}/receipts`);
    return readCollection<Receipt>(payload, "receipts");
  }

  async cancelTask(taskId: string): Promise<RuntimeTaskView> {
    return normalizeTaskView(
      await this.request(`/tasks/${encodeURIComponent(taskId)}/control/cancel`, { method: "POST" })
    );
  }

  async *watchEvents(taskId: string, options: WatchEventsOptions = {}): AsyncIterable<TaskEvent> {
    let after = options.afterSequence ?? 0;
    const pollIntervalMs = Math.max(250, options.pollIntervalMs ?? 1_000);
    while (!options.signal?.aborted) {
      const events = await this.listEvents(taskId, after);
      for (const event of events) {
        after = Math.max(after, event.sequence);
        yield event;
      }
      await abortableDelay(pollIntervalMs, options.signal);
    }
  }

  protected async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers = new Headers(init.headers);
    if (!headers.has("accept")) headers.set("accept", "application/json");
    if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
    const response = await this.fetcher(`${this.baseUrl}${path}`, {
      ...init,
      credentials: "same-origin",
      headers
    });
    const payload = (await response.json().catch(() => undefined)) as
      | T
      | { error?: { code?: string; message?: string; details?: unknown } }
      | undefined;
    if (!response.ok) {
      const error = payload && typeof payload === "object" && "error" in payload ? payload.error : undefined;
      throw new MorphRuntimeApiError(
        response.status,
        error?.code ?? "MORPH_RUNTIME_API_ERROR",
        error?.message ?? `Morph Runtime API returned ${response.status}`,
        error?.details
      );
    }
    return payload as T;
  }
}

export class HttpMorphTrustedHostClient extends HttpMorphRuntimeClient implements MorphTrustedHostClient {
  private session?: { csrfToken: string; expiresAt: number };
  private sessionRequest?: Promise<{ csrfToken: string; expiresAt: number }>;

  constructor(options: HttpMorphTrustedHostClientOptions = {}) {
    super(options);
  }

  async decideApproval(
    taskId: string,
    approval: Pick<ApprovalRequest, "id" | "snapshotId" | "snapshotHash" | "previewHash">,
    decision: "approve" | "reject"
  ): Promise<RuntimeTaskView> {
    const presence = await this.trustedRequest<{ userPresenceToken: string }>(
      `/tasks/${encodeURIComponent(taskId)}/approvals/${encodeURIComponent(approval.id)}/presence-challenges`,
      { method: "POST", body: "{}" }
    );
    const payload = await this.trustedRequest<unknown>(
      `/tasks/${encodeURIComponent(taskId)}/approvals/${encodeURIComponent(approval.id)}/decide`,
      {
        method: "POST",
        body: JSON.stringify({
          decision,
          snapshotId: approval.snapshotId,
          snapshotHash: approval.snapshotHash,
          previewHash: approval.previewHash,
          userPresenceToken: presence.userPresenceToken
        })
      }
    );
    return normalizeTaskView(payload);
  }

  private async trustedRequest<T>(path: string, init: RequestInit): Promise<T> {
    let session = await this.ensureSession();
    try {
      return await this.request<T>(path, { ...init, headers: withCsrf(init.headers, session.csrfToken) });
    } catch (error) {
      if (!(error instanceof MorphRuntimeApiError) || error.status !== 403 || !isSessionError(error.code)) {
        throw error;
      }
      this.session = undefined;
      session = await this.ensureSession();
      return this.request<T>(path, { ...init, headers: withCsrf(init.headers, session.csrfToken) });
    }
  }

  private async ensureSession(): Promise<{ csrfToken: string; expiresAt: number }> {
    if (this.session && this.session.expiresAt > Date.now() + 1_000) return this.session;
    if (this.sessionRequest) return this.sessionRequest;
    this.sessionRequest = this.request<{ csrfToken: string; expiresAt: string }>(
      "/trusted-host/sessions",
      { method: "POST", body: "{}" }
    ).then((grant) => {
      const expiresAt = Date.parse(grant.expiresAt);
      if (!grant.csrfToken || !Number.isFinite(expiresAt)) {
        throw new MorphRuntimeApiError(
          500,
          "INVALID_TRUSTED_HOST_SESSION",
          "Morph returned an invalid trusted-host session"
        );
      }
      const session = { csrfToken: grant.csrfToken, expiresAt };
      this.session = session;
      return session;
    }).finally(() => {
      this.sessionRequest = undefined;
    });
    return this.sessionRequest;
  }
}

function withCsrf(headers: RequestInit["headers"], csrfToken: string): Headers {
  const result = new Headers(headers);
  result.set("x-morph-csrf", csrfToken);
  return result;
}

function isSessionError(code: string): boolean {
  return code.startsWith("TrustedHostSession") || code.startsWith("TrustedHostCsrf");
}

function normalizeTaskView(payload: unknown): RuntimeTaskView {
  if (!payload || typeof payload !== "object") {
    throw new MorphRuntimeApiError(500, "INVALID_RUNTIME_RESPONSE", "Morph returned an invalid task response");
  }
  const record = payload as Record<string, unknown>;
  const task = (record.task && typeof record.task === "object" ? record.task : record) as Task;
  const approvals = Array.isArray(record.approvals)
    ? (record.approvals as ApprovalRequest[])
    : record.approval && typeof record.approval === "object"
      ? [record.approval as ApprovalRequest]
      : [];
  return {
    task,
    approvals,
    ...(record.receipt && typeof record.receipt === "object" ? { receipt: record.receipt as Receipt } : {}),
    ...(record.contract && typeof record.contract === "object"
      ? { contract: record.contract as Record<string, unknown> }
      : {})
  };
}

function readCollection<T>(payload: unknown, key: string): T[] {
  if (Array.isArray(payload)) return payload as T[];
  if (!payload || typeof payload !== "object") return [];
  const record = payload as Record<string, unknown>;
  if (Array.isArray(record[key])) return record[key] as T[];
  if (Array.isArray(record.items)) return record.items as T[];
  return [];
}

function abortableDelay(durationMs: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timeout);
      signal?.removeEventListener("abort", finish);
      resolve();
    };
    const timeout = setTimeout(finish, durationMs);
    signal?.addEventListener("abort", finish, { once: true });
  });
}

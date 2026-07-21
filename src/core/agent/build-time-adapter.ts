/**
 * Boundary between Morph's factories and the user's existing coding agent.
 *
 * Morph owns the context/output contracts and persists the resulting artifacts;
 * the adapter only transports a run to an external agent. It intentionally has
 * no model, planner, memory, prompt loop, or tool implementation.
 */
export type BuildTimeRunKind = "capability" | "workflow" | "experience" | "distillation";

export interface StartBuildTimeAgentRunRequest {
  runKind: BuildTimeRunKind;
  contextPackRef: string;
  workspaceRef: string;
  outputSchemaRef: string;
  baseRevisionHash?: string;
}

export interface AgentRunEvent {
  sequence: number;
  type: "accepted" | "progress" | "artifact" | "completed" | "failed";
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface GenerationPatch {
  id: string;
  artifactKind: "capability" | "workflow" | "experience" | "test" | "distillation";
  targetRef: string;
  baseRevisionHash?: string;
  content: unknown;
  contentHash: string;
}

export interface GenerationResult {
  externalRunId: string;
  status: "completed" | "failed" | "cancelled";
  patches: GenerationPatch[];
  summary?: string;
}

export interface BuildTimeAgentAdapter {
  startRun(request: StartBuildTimeAgentRunRequest): Promise<{ externalRunId: string }>;
  subscribe(externalRunId: string): AsyncIterable<AgentRunEvent>;
  getResult(externalRunId: string): Promise<GenerationResult>;
  cancel(externalRunId: string): Promise<void>;
}

export class AgentAdapterNotConfiguredError extends Error {
  readonly code = "AGENT_NOT_CONFIGURED";

  constructor() {
    super("No external coding agent adapter is configured");
  }
}

/**
 * The V1 default. Factory services can depend on the interface immediately,
 * while their deterministic demo generators remain the active implementation.
 */
export class UnconfiguredBuildTimeAgentAdapter implements BuildTimeAgentAdapter {
  async startRun(_request: StartBuildTimeAgentRunRequest): Promise<{ externalRunId: string }> {
    throw new AgentAdapterNotConfiguredError();
  }

  async *subscribe(_externalRunId: string): AsyncIterable<AgentRunEvent> {
    throw new AgentAdapterNotConfiguredError();
  }

  async getResult(_externalRunId: string): Promise<GenerationResult> {
    throw new AgentAdapterNotConfiguredError();
  }

  async cancel(_externalRunId: string): Promise<void> {
    throw new AgentAdapterNotConfiguredError();
  }
}

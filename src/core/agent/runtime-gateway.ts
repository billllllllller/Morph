import type {
  CapabilityDefinition,
  CapabilityPackage,
  CapabilityRelease,
  RegistryEntry,
  RiskClass,
  Task
} from "../../shared/contracts.js";
import { CapabilityFactoryService } from "../capability/service.js";
import { capabilityPackageDigest } from "../capability/openapi.js";
import { sha256 } from "../lib/hash.js";
import { createId } from "../lib/ids.js";
import {
  RuntimeError,
  TaskService,
  type RuntimeActionOutcome,
  type RuntimeExecutionContract
} from "../runtime/index.js";
import type { MorphDatabase } from "../storage/database.js";
import {
  AgentBootstrapAuthenticator,
  AgentTaskTokenService,
  type AgentBootstrapCredential,
  type AgentPrincipal,
  type RawAgentBootstrapCredential
} from "./auth.js";
import {
  ALL_AGENT_TASK_TOKEN_SCOPES,
  assertAgentExecutionContractIntegrity,
  createAgentExecutionContract,
  type AgentCapabilityLock,
  type AgentDecision,
  type AgentDecisionCheckpoint,
  type AgentExecutionBudgets,
  type AgentExecutionContract,
  type AgentObservation,
  type AgentReceiptSummary,
  type AgentRuntimeState,
  type AgentTaskEvent,
  type AgentTaskTokenClaims,
  type AgentTaskTokenScope,
  type AgentTrustedSurface,
  type CreateAgentTaskRequest,
  type CreateAgentTaskResponse,
  type PlannerCatalogProjection,
  type PlannerCapability,
  type ProposalReceipt
} from "./contracts.js";
import { DatabaseAgentTaskTokenRepository } from "./database-token-repository.js";

const ENTITY = {
  task: "task",
  contract: "execution_contract",
  taskCreationIdempotency: "agent_task_creation_idempotency",
  checkpoint: "agent_decision_checkpoint",
  observation: "agent_observation",
  state: "agent_runtime_state",
  receipt: "receipt"
} as const;

const DEFAULT_BUDGETS: AgentExecutionBudgets = Object.freeze({
  maxSteps: 8,
  maxCalls: 6,
  maxWriteCalls: 2,
  maxDenials: 2,
  maxDurationMs: 10 * 60_000
});

const MAX_BUDGETS: AgentExecutionBudgets = Object.freeze({
  maxSteps: 32,
  maxCalls: 24,
  maxWriteCalls: 8,
  maxDenials: 8,
  maxDurationMs: 60 * 60_000
});

const DEFAULT_SUCCESS_ASSERTION = "morph.strong_effect_verified";
const MAX_AGENT_JSON_BYTES = 128 * 1024;
const MAX_AGENT_EVENTS = 100;
const ACTIVE_AGENT_DECISION_KINDS = [
  "action_proposal",
  "handoff_request",
  "completion_proposal"
] as const satisfies readonly AgentDecision["kind"][];

interface AgentTaskCreationIdempotencyRecord {
  readonly idempotencyHash: string;
  readonly requestHash: string;
  readonly taskId: string;
  readonly agentId: string;
  readonly workspaceId: string;
  readonly createdAt: string;
}

interface AgentTaskCreationIdempotencyContext {
  readonly idempotencyHash: string;
  readonly requestHash: string;
}

export interface AgentRuntimeGatewayOptions {
  bootstrapCredentials?: readonly (AgentBootstrapCredential | RawAgentBootstrapCredential)[];
  /** Convenience for local/E2E configuration; never returned by a descriptor. */
  bootstrapToken?: string;
  bootstrapAgentId?: string;
  bootstrapWorkspaceId?: string;
  taskTokenSecret?: string;
  taskTokenTtlSeconds?: number;
  permitSecret?: string;
  policy?: AgentBootstrapPolicy;
  now?: () => Date;
  taskService?: TaskService;
}

export interface AgentBootstrapPolicy {
  /** If set, task allowlists must be a subset of these exact refs. */
  allowedCapabilityRefs?: readonly string[];
  /** Irreversible writes are excluded by default. */
  allowedRisks?: readonly RiskClass[];
  budgetCeiling?: Partial<AgentExecutionBudgets>;
  /** Server-owned target; Agent task input cannot select another account. */
  targetAccountRef?: string;
}

export interface AgentIntegrationStatus {
  configured: boolean;
  buildTimeAdapter: {
    interfaceVersion: "1.0";
    configured: false;
    status: "reserved";
    runKinds: Array<"capability" | "workflow" | "experience" | "distillation">;
  };
  runtimeGateway: {
    interfaceVersion: "1.0";
    decisionKinds: Array<AgentDecision["kind"]>;
    transport: "http";
    eventDelivery: "cursor_polling";
    auth: {
      taskCreation: "bootstrap_bearer";
      taskRuntime: "task_scoped_bearer";
    };
    endpointBase: "/api/v1/agent";
    approvalSurface: "/runtime?taskId={taskId}";
  };
  message: string;
  nextStep: string;
  securityBoundary: {
    agentCan: string[];
    agentCannot: string[];
    trustedHostOnly: string[];
  };
  endpoints: Array<{
    method: "GET" | "POST";
    path: string;
    purpose: string;
    auth: "none" | "integration" | "task";
  }>;
}

/**
 * Protocol boundary for a user-supplied Agent. It accepts one bounded proposal
 * at a time and delegates every capability action to TaskService's sole Runtime
 * Action Authority. No model, planner, provider credential, permit or approval
 * mutation is implemented here.
 */
export class AgentRuntimeGateway {
  private readonly now: () => Date;
  private readonly bootstrap: AgentBootstrapAuthenticator;
  private readonly taskTokens: AgentTaskTokenService;
  private readonly runtime: TaskService;
  private readonly capabilities: CapabilityFactoryService;
  private readonly policy: Required<Pick<AgentBootstrapPolicy, "allowedRisks" | "targetAccountRef">> &
    Pick<AgentBootstrapPolicy, "allowedCapabilityRefs" | "budgetCeiling">;

  constructor(
    private readonly db: MorphDatabase,
    options: AgentRuntimeGatewayOptions = {}
  ) {
    this.now = options.now ?? (() => new Date());
    this.policy = {
      allowedRisks: options.policy?.allowedRisks ?? ["read", "local_transform", "reversible_write"],
      targetAccountRef: options.policy?.targetAccountRef?.trim() || "demo-calendar:primary",
      ...(options.policy?.allowedCapabilityRefs
        ? { allowedCapabilityRefs: [...options.policy.allowedCapabilityRefs] }
        : {}),
      ...(options.policy?.budgetCeiling ? { budgetCeiling: { ...options.policy.budgetCeiling } } : {})
    };
    const convenienceCredential = options.bootstrapToken
      ? [{
          token: options.bootstrapToken,
          agentId: options.bootstrapAgentId ?? "external-agent",
          workspaceId: options.bootstrapWorkspaceId ?? "demo"
        } satisfies RawAgentBootstrapCredential]
      : undefined;
    this.bootstrap = new AgentBootstrapAuthenticator({
      credentials: options.bootstrapCredentials ?? convenienceCredential
    });
    this.taskTokens = new AgentTaskTokenService(
      new DatabaseAgentTaskTokenRepository(db),
      {
        ...(options.taskTokenSecret ? { signingSecret: options.taskTokenSecret } : {}),
        ...(options.taskTokenTtlSeconds ? { ttlSeconds: options.taskTokenTtlSeconds } : {}),
        now: this.now
      }
    );
    this.runtime = options.taskService ?? new TaskService(db, {
      now: this.now,
      ...(options.permitSecret ? { permitSecret: options.permitSecret } : {})
    });
    this.capabilities = new CapabilityFactoryService(db, this.now);
  }

  get configured(): boolean {
    return this.bootstrap.configured;
  }

  describe(): AgentIntegrationStatus {
    return {
      configured: this.configured,
      buildTimeAdapter: {
        interfaceVersion: "1.0",
        configured: false,
        status: "reserved",
        runKinds: ["capability", "workflow", "experience", "distillation"]
      },
      runtimeGateway: {
        interfaceVersion: "1.0",
        decisionKinds: [...ACTIVE_AGENT_DECISION_KINDS],
        transport: "http",
        eventDelivery: "cursor_polling",
        auth: {
          taskCreation: "bootstrap_bearer",
          taskRuntime: "task_scoped_bearer"
        },
        endpointBase: "/api/v1/agent",
        approvalSurface: "/runtime?taskId={taskId}"
      },
      message: this.configured
        ? "External Agent Runtime Gateway is configured; Morph remains the only execution authority"
        : "The Agent Runtime Gateway is implemented but no bootstrap credential is configured",
      nextStep: this.configured
        ? "Create an Agent task with the bootstrap Bearer credential, then use its task-scoped grant"
        : "Configure MORPH_AGENT_BOOTSTRAP_TOKEN and MORPH_AGENT_TASK_TOKEN_SECRET",
      securityBoundary: {
        agentCan: [
          "Read its immutable execution contract and allowlisted catalog",
          "Submit one typed proposal at a time",
          "Poll redacted observations and the terminal Receipt summary",
          "Resolve a credential-free trusted-host handoff URL"
        ],
        agentCannot: [
          "Approve a consequential effect",
          "Receive provider credentials, Connection handles, Permits or verifier controls",
          "Call an Adapter directly or invoke verification-only capabilities",
          "Declare its own result verified"
        ],
        trustedHostOnly: [
          "Render exact effect previews",
          "Collect local user presence and approval decisions",
          "Cancel tasks and present full Receipt evidence"
        ]
      },
      endpoints: [
        { method: "GET", path: "/api/v1/integrations/agent", purpose: "Public integration descriptor", auth: "none" },
        { method: "POST", path: "/api/v1/agent/tasks", purpose: "Create a bounded Agent task", auth: "integration" },
        { method: "POST", path: "/api/v1/agent/tasks/{taskId}/token/refresh", purpose: "Reissue an expired task grant", auth: "integration" },
        { method: "GET", path: "/api/v1/agent/tasks/{taskId}/contract", purpose: "Read the immutable contract", auth: "task" },
        { method: "GET", path: "/api/v1/agent/tasks/{taskId}/catalog", purpose: "Read the callable catalog", auth: "task" },
        { method: "GET", path: "/api/v1/agent/tasks/{taskId}/events", purpose: "Poll redacted observations", auth: "task" },
        { method: "POST", path: "/api/v1/agent/tasks/{taskId}/decisions", purpose: "Submit one structured proposal", auth: "task" },
        { method: "POST", path: "/api/v1/agent/tasks/{taskId}/trusted-surfaces/approval/open", purpose: "Resolve the trusted approval surface URL", auth: "task" },
        { method: "GET", path: "/api/v1/agent/tasks/{taskId}/receipt", purpose: "Read the terminal Receipt summary", auth: "task" }
      ]
    };
  }

  createTask(authorizationHeader: string | undefined, value: unknown): CreateAgentTaskResponse {
    const principal = this.bootstrap.authorizeBearer(authorizationHeader);
    const request = parseCreateTaskRequest(value);
    // The outer transaction serializes the idempotency lookup with creation.
    // registerAgentTask uses a nested savepoint, so the Task, Contract, state,
    // idempotency record and token hash still commit or roll back together.
    return this.db.transaction(() => this.createOrReplayTask(principal, request));
  }

  private createOrReplayTask(
    principal: AgentPrincipal,
    request: CreateAgentTaskRequest
  ): CreateAgentTaskResponse {
    const idempotency = taskCreationIdempotencyContext(principal, request);
    if (idempotency) {
      const existing = this.db.get<AgentTaskCreationIdempotencyRecord>(
        ENTITY.taskCreationIdempotency,
        idempotency.idempotencyHash
      )?.data;
      if (existing) return this.replayTaskCreation(principal, idempotency, existing);
    }

    const budgets = resolveBudgets(request.budgets, this.policy.budgetCeiling);
    if (request.minimumEvidenceStrength && request.minimumEvidenceStrength !== "strong") {
      throw new RuntimeError(
        400,
        "AgentEvidencePolicyUnsupported",
        "Morph V1 Agent completion requires strong evidence"
      );
    }
    const registry = this.capabilities.listRegistry(principal.workspaceId);
    const capabilityLock = buildCapabilityLock(
      request.capabilityAllowlist,
      registry,
      budgets,
      this.policy
    );
    if (
      request.successAssertions &&
      (request.successAssertions.length !== 1 || request.successAssertions[0] !== DEFAULT_SUCCESS_ASSERTION)
    ) {
      throw new RuntimeError(
        400,
        "AgentSuccessAssertionUnsupported",
        `Morph V1 supports only the machine assertion ${DEFAULT_SUCCESS_ASSERTION}`
      );
    }
    const now = this.nowIso();
    const taskId = createId("task");
    const contractId = createId("agent_contract");
    const requestedInput = cloneJsonRecord(request.input ?? {});
    if (
      typeof requestedInput.calendarName === "string" &&
      requestedInput.calendarName.trim() !== this.policy.targetAccountRef
    ) {
      throw new RuntimeError(
        403,
        "AgentTargetAccountForbidden",
        "Agent task input cannot select a target account outside the server policy"
      );
    }
    const boundInput = {
      ...requestedInput,
      calendarName: this.policy.targetAccountRef
    };
    const boundConstraints = {
      ...cloneJsonRecord(request.constraints ?? {}),
      targetAccountRef: this.policy.targetAccountRef
    };
    let contract: AgentExecutionContract;
    try {
      contract = createAgentExecutionContract({
        id: contractId,
        taskId,
        revision: 1,
        status: "active",
        goal: request.goal.trim(),
        input: boundInput,
        constraints: boundConstraints,
        capabilityLock,
        budgets,
        outputSchema: cloneJsonRecord(request.outputSchema ?? {
          type: "object",
          additionalProperties: true
        }),
        successAssertions: Object.freeze([DEFAULT_SUCCESS_ASSERTION]),
        minimumEvidenceStrength: "strong",
        createdAt: now
      });
    } catch (error) {
      throw new RuntimeError(
        400,
        "InvalidAgentExecutionContract",
        error instanceof Error ? error.message : "Agent execution contract is invalid"
      );
    }
    const task: Task = {
      id: taskId,
      mode: "agent",
      controllerStatus: "ready",
      outcomeStatus: "pending",
      input: boundInput,
      context: {
        goal: contract.goal,
        constraints: boundConstraints,
        agent: { agentId: principal.agentId, workspaceId: principal.workspaceId }
      },
      contractId,
      contractRevision: contract.revision,
      contractHash: contract.contractHash,
      approvalIds: [],
      createdAt: now,
      updatedAt: now
    };
    const state: AgentRuntimeState = {
      taskId,
      contractId,
      contractRevision: contract.revision,
      status: "waiting_for_proposal",
      lastDecisionSequence: 0,
      stepCount: 0,
      callCount: 0,
      writeCallCount: 0,
      denialCount: 0,
      startedAt: now,
      updatedAt: now
    };

    let grant: ReturnType<AgentTaskTokenService["issue"]> | undefined;
    this.db.transaction(() => {
      this.runtime.registerAgentTask(
        task,
        contract as unknown as RuntimeExecutionContract,
        principal.workspaceId
      );
      this.db.put(ENTITY.state, state.taskId, state, {
        status: state.status,
        workspaceId: principal.workspaceId
      });
      if (idempotency) {
        const idempotencyRecord: AgentTaskCreationIdempotencyRecord = {
          idempotencyHash: idempotency.idempotencyHash,
          requestHash: idempotency.requestHash,
          taskId,
          agentId: principal.agentId,
          workspaceId: principal.workspaceId,
          createdAt: now
        };
        this.db.put(
          ENTITY.taskCreationIdempotency,
          idempotencyRecord.idempotencyHash,
          idempotencyRecord,
          { status: "active", workspaceId: principal.workspaceId }
        );
      }
      grant = this.taskTokens.issue({
        ...principal,
        taskId,
        contractId,
        contractRevision: contract.revision,
        scopes: ALL_AGENT_TASK_TOKEN_SCOPES
      });
      this.emit(taskId, "agent.task_created", {
        taskId,
        contractId,
        contractRevision: contract.revision,
        contractHash: contract.contractHash
      });
    });
    if (!grant) throw new RuntimeError(500, "AgentTaskGrantFailed", "Agent task grant was not created");
    return { taskId, taskToken: grant.token, expiresAt: grant.expiresAt };
  }

  private replayTaskCreation(
    principal: AgentPrincipal,
    idempotency: AgentTaskCreationIdempotencyContext,
    record: AgentTaskCreationIdempotencyRecord
  ): CreateAgentTaskResponse {
    if (
      record.idempotencyHash !== idempotency.idempotencyHash ||
      record.agentId !== principal.agentId ||
      record.workspaceId !== principal.workspaceId ||
      typeof record.taskId !== "string" ||
      !record.taskId ||
      !/^sha256:[a-f0-9]{64}$/.test(record.requestHash)
    ) {
      throw new RuntimeError(
        409,
        "AgentTaskIdempotencyRecordInvalid",
        "Agent task creation idempotency record is invalid"
      );
    }
    if (record.requestHash !== idempotency.requestHash) {
      throw new RuntimeError(
        409,
        "AgentTaskIdempotencyConflict",
        "Agent task creation idempotency key was reused for a different request"
      );
    }

    const taskEntity = this.db.get<Task>(ENTITY.task, record.taskId);
    if (!taskEntity || taskEntity.data.mode !== "agent") {
      throw new RuntimeError(
        409,
        "AgentTaskIdempotencyRecordInvalid",
        "Idempotent Agent task is unavailable"
      );
    }
    const boundAgent = asRecord(taskEntity.data.context.agent);
    if (
      taskEntity.workspaceId !== principal.workspaceId ||
      boundAgent.agentId !== principal.agentId ||
      boundAgent.workspaceId !== principal.workspaceId
    ) {
      throw new RuntimeError(
        409,
        "AgentTaskIdempotencyRecordInvalid",
        "Idempotent Agent task ownership binding is invalid"
      );
    }
    const contract = this.requireContract(record.taskId);
    const grant = this.taskTokens.issue({
      ...principal,
      taskId: record.taskId,
      contractId: contract.id,
      contractRevision: contract.revision,
      scopes: ALL_AGENT_TASK_TOKEN_SCOPES
    });
    this.emit(record.taskId, "agent.task_creation_replayed", {
      taskId: record.taskId,
      contractId: contract.id,
      contractRevision: contract.revision,
      expiresAt: grant.expiresAt
    });
    return { taskId: record.taskId, taskToken: grant.token, expiresAt: grant.expiresAt };
  }

  getContract(
    taskId: string,
    authorizationHeader: string | undefined
  ): AgentExecutionContract {
    this.authorizeTask(taskId, authorizationHeader, ["contract:read"]);
    return this.requireContract(taskId);
  }

  refreshTaskToken(
    taskId: string,
    authorizationHeader: string | undefined
  ): CreateAgentTaskResponse {
    const principal = this.bootstrap.authorizeBearer(authorizationHeader);
    const taskEntity = this.db.get<Task>(ENTITY.task, taskId);
    if (!taskEntity || taskEntity.data.mode !== "agent") {
      throw new RuntimeError(404, "AgentTaskNotFound", `Agent task ${taskId} was not found`);
    }
    const task = taskEntity.data;
    const boundAgent = asRecord(task.context.agent);
    if (taskEntity.workspaceId !== principal.workspaceId || boundAgent.agentId !== principal.agentId) {
      throw new RuntimeError(403, "AgentTaskRefreshForbidden", "Bootstrap principal does not own this Agent task");
    }
    const contract = this.requireContract(taskId);
    const grant = this.taskTokens.issue({
      ...principal,
      taskId,
      contractId: contract.id,
      contractRevision: contract.revision,
      scopes: ALL_AGENT_TASK_TOKEN_SCOPES
    });
    this.emit(taskId, "agent.task_token_refreshed", {
      taskId,
      contractId: contract.id,
      contractRevision: contract.revision,
      expiresAt: grant.expiresAt
    });
    return { taskId, taskToken: grant.token, expiresAt: grant.expiresAt };
  }

  getCatalog(
    taskId: string,
    authorizationHeader: string | undefined
  ): PlannerCatalogProjection {
    const claims = this.authorizeTask(taskId, authorizationHeader, ["catalog:read"]);
    const contract = this.requireContract(taskId);
    const capabilities = contract.capabilityLock
      .filter((lock) => lock.exposure === "agent")
      .map((lock): PlannerCapability => this.projectCapability(lock, claims.workspaceId))
      .sort((left, right) => left.capabilityRef.localeCompare(right.capabilityRef));
    return {
      taskId,
      contractId: contract.id,
      contractRevision: contract.revision,
      contractHash: contract.contractHash,
      capabilities
    };
  }

  submitDecision(
    taskId: string,
    authorizationHeader: string | undefined,
    value: unknown
  ): ProposalReceipt {
    this.authorizeTask(taskId, authorizationHeader, ["decision:write"]);
    this.reconcilePendingActions(taskId);
    const decision = parseAgentDecision(value);
    if (decision.kind === "input_request" || decision.kind === "connection_request") {
      throw new RuntimeError(
        501,
        "AgentDecisionKindNotAvailable",
        `${decision.kind} is reserved until a trusted resolution endpoint is configured`
      );
    }
    const contract = this.requireContract(taskId);
    const decisionHash = sha256(decision);
    const idempotencyHash = sha256({ taskId, idempotencyKey: decision.idempotencyKey });
    const existing = this.findCheckpoint(taskId, idempotencyHash);
    if (existing) {
      if (existing.decisionHash !== decisionHash) {
        throw new RuntimeError(
          409,
          "AgentDecisionIdempotencyConflict",
          "The Agent decision idempotency key was reused for a different proposal"
        );
      }
      return checkpointReceipt(existing);
    }

    this.assertDecisionContract(decision, contract);
    const task = this.requireTask(taskId);
    if (task.controllerStatus === "stopped") {
      throw new RuntimeError(409, "AgentTaskStopped", "A stopped Agent task cannot accept a new proposal");
    }
    const state = this.requireState(taskId);
    this.assertRuntimeBudget(state, contract);
    if (decision.decisionSequence !== state.lastDecisionSequence + 1) {
      throw new RuntimeError(
        409,
        "AgentDecisionSequenceMismatch",
        `Expected decision sequence ${state.lastDecisionSequence + 1}`
      );
    }

    const checkpoint = this.createCheckpoint(taskId, decision, decisionHash, idempotencyHash);
    this.persistCheckpoint(checkpoint);
    this.saveState({
      ...state,
      status: "running",
      lastDecisionSequence: decision.decisionSequence,
      stepCount: state.stepCount + 1,
      pendingDecisionId: checkpoint.id,
      updatedAt: this.nowIso()
    });
    this.emit(taskId, "agent.decision_accepted", {
      decisionId: checkpoint.id,
      decisionSequence: checkpoint.decisionSequence,
      kind: checkpoint.kind,
      checkpointHash: checkpoint.checkpointHash
    });

    try {
      switch (decision.kind) {
        case "action_proposal":
          return this.handleActionProposal(contract, decision, checkpoint);
        case "handoff_request":
          return this.handleHandoff(task, decision, checkpoint);
        case "completion_proposal":
          return this.handleCompletion(task, contract, decision, checkpoint);
      }
    } catch (error) {
      if (error instanceof RuntimeError && error.statusCode < 500) {
        return this.rejectStructuredDecision(contract, checkpoint, error);
      }
      return this.failStructuredDecision(contract, checkpoint);
    }
  }

  listEvents(
    taskId: string,
    authorizationHeader: string | undefined,
    cursor?: string
  ): { events: AgentTaskEvent[]; nextCursor?: string } {
    this.authorizeTask(taskId, authorizationHeader, ["events:read"]);
    this.reconcilePendingActions(taskId);
    const afterSequence = parseCursor(cursor);
    const events = this.db
      .listEvents<Record<string, unknown>>(taskId, afterSequence)
      .filter((event) => event.type.startsWith("agent."))
      .slice(0, MAX_AGENT_EVENTS)
      .map((event): AgentTaskEvent => ({
        sequence: event.sequence,
        cursor: String(event.sequence),
        type: event.type,
        payload: redactForAgent(event.payload),
        createdAt: event.createdAt
      }));
    const last = events.at(-1);
    return {
      events,
      ...(last ? { nextCursor: last.cursor } : cursor ? { nextCursor: cursor } : {})
    };
  }

  getReceipt(
    taskId: string,
    authorizationHeader: string | undefined
  ): AgentReceiptSummary {
    this.authorizeTask(taskId, authorizationHeader, ["receipt:read"]);
    this.reconcilePendingActions(taskId);
    const task = this.requireTask(taskId);
    if (!task.receiptId) {
      if (task.controllerStatus === "stopped") {
        return {
          taskId,
          outcomeStatus: task.outcomeStatus,
          summary: task.stopReason ?? "Agent task stopped without a verified completion receipt"
        };
      }
      throw new RuntimeError(409, "AgentReceiptNotReady", "Agent task has not completed verification");
    }
    const receipt = this.runtime.listReceipts(taskId).find((candidate) => candidate.id === task.receiptId);
    if (!receipt) throw new RuntimeError(409, "AgentReceiptUnavailable", "Agent receipt is unavailable");
    return {
      taskId,
      outcomeStatus: receipt.outcomeStatus,
      summary: receipt.summary,
      receiptId: receipt.id,
      integrity: receipt.integrity
    };
  }

  openTrustedSurface(
    taskId: string,
    surface: string,
    authorizationHeader: string | undefined
  ): AgentTrustedSurface {
    this.authorizeTask(taskId, authorizationHeader, ["events:read"]);
    if (surface !== "approval") {
      throw new RuntimeError(404, "TrustedSurfaceNotFound", `Trusted surface ${surface} is not available`);
    }
    const task = this.requireTask(taskId);
    const hasPendingApproval = task.approvalIds.some(
      (id) => this.db.get<{ status: string }>("approval_request", id)?.data.status === "pending"
    );
    return {
      taskId,
      surface: "approval",
      status: hasPendingApproval ? "ready" : "not_ready",
      url: `/runtime?taskId=${encodeURIComponent(taskId)}`
    };
  }

  private handleActionProposal(
    contract: AgentExecutionContract,
    decision: Extract<AgentDecision, { kind: "action_proposal" }>,
    checkpoint: AgentDecisionCheckpoint
  ): ProposalReceipt {
    try {
      const submission = this.runtime.submitAction({
        taskId: contract.taskId,
        source: { kind: "agent_decision", decisionId: checkpoint.id },
        capabilityRef: decision.capabilityRef,
        canonicalInput: cloneJsonRecord(decision.input),
        rationaleSummary:
          decision.rationaleSummary?.trim() || `External Agent proposed ${decision.capabilityRef}`,
        idempotencyKey: `agent:${contract.taskId}:${checkpoint.id}`,
        completionPolicy: "return_control"
      });
      const current = this.requireState(contract.taskId);
      const isWrite = submission.kind === "approval_required";
      const nextState: AgentRuntimeState = {
        ...current,
        status: isWrite ? "waiting_for_approval" : "waiting_for_proposal",
        callCount: current.callCount + 1,
        writeCallCount: current.writeCallCount + (isWrite ? 1 : 0),
        ...(isWrite ? { pendingDecisionId: checkpoint.id } : { pendingDecisionId: undefined }),
        updatedAt: this.nowIso()
      };
      this.saveState(nextState);

      if (submission.kind === "approval_required") {
        const updated = this.updateCheckpoint(checkpoint, {
          status: "waiting_for_approval",
          actionIntentId: submission.action.id,
          approvalId: submission.approval.id
        });
        this.emit(contract.taskId, "agent.approval_required", {
          decisionId: checkpoint.id,
          actionIntentId: submission.action.id,
          approvalId: submission.approval.id,
          capabilityRef: submission.action.capabilityRef,
          title: submission.approval.title
        });
        return checkpointReceipt(updated);
      }

      const observation = this.createObservation({
        taskId: contract.taskId,
        decisionId: checkpoint.id,
        type: "read_result",
        data: {
          actionIntentId: submission.action.id,
          capabilityRef: submission.action.capabilityRef,
          output: this.projectReadOutput(
            contract,
            submission.action.capabilityRef,
            submission.output
          )
        },
        provenance: {
          trust: "provider_observed",
          invocationId: submission.invocation.id,
          evidenceRefs: []
        }
      });
      const updated = this.updateCheckpoint(checkpoint, {
        status: "completed",
        actionIntentId: submission.action.id,
        observationRefs: [observation.id]
      });
      return checkpointReceipt(updated);
    } catch (error) {
      if (!(error instanceof RuntimeError) || error.statusCode >= 500) throw error;
      return this.rejectActionProposal(contract, checkpoint, error);
    }
  }

  private rejectActionProposal(
    contract: AgentExecutionContract,
    checkpoint: AgentDecisionCheckpoint,
    error: RuntimeError
  ): ProposalReceipt {
    const observation = this.createObservation({
      taskId: contract.taskId,
      decisionId: checkpoint.id,
      type: "policy_denied",
      data: { code: error.code, message: error.message },
      provenance: { trust: "policy", evidenceRefs: [] }
    });
    const updated = this.updateCheckpoint(checkpoint, {
      status: "rejected",
      observationRefs: [observation.id]
    });
    const state = this.requireState(contract.taskId);
    const denialCount = state.denialCount + 1;
    const exhausted = denialCount > contract.budgets.maxDenials;
    this.saveState({
      ...state,
      status: exhausted ? "stopped" : "waiting_for_proposal",
      denialCount,
      pendingDecisionId: undefined,
      updatedAt: this.nowIso()
    });
    if (exhausted) this.stopTask(contract.taskId, "agent_denial_budget_exhausted", "unverified");
    return checkpointReceipt(updated);
  }

  private rejectStructuredDecision(
    contract: AgentExecutionContract,
    checkpoint: AgentDecisionCheckpoint,
    error: RuntimeError
  ): ProposalReceipt {
    const latest = this.db.get<AgentDecisionCheckpoint>(ENTITY.checkpoint, checkpoint.id)?.data ?? checkpoint;
    if (latest.status === "rejected") return checkpointReceipt(latest);
    const observation = this.createObservation({
      taskId: contract.taskId,
      decisionId: checkpoint.id,
      type: "policy_denied",
      data: { decisionKind: checkpoint.kind, code: error.code, message: error.message },
      provenance: { trust: "policy", evidenceRefs: [] }
    });
    const updated = this.updateCheckpoint(latest, {
      status: "rejected",
      observationRefs: [...latest.observationRefs, observation.id]
    });
    const state = this.requireState(contract.taskId);
    const denialCount = state.denialCount + 1;
    const exhausted = denialCount > contract.budgets.maxDenials;
    this.saveState({
      ...state,
      status: exhausted ? "stopped" : "waiting_for_proposal",
      denialCount,
      pendingDecisionId: undefined,
      updatedAt: this.nowIso()
    });
    if (exhausted) this.stopTask(contract.taskId, "agent_denial_budget_exhausted", "unverified");
    return checkpointReceipt(updated);
  }

  private failStructuredDecision(
    contract: AgentExecutionContract,
    checkpoint: AgentDecisionCheckpoint
  ): ProposalReceipt {
    const latest = this.db.get<AgentDecisionCheckpoint>(ENTITY.checkpoint, checkpoint.id)?.data ?? checkpoint;
    const observation = this.createObservation({
      taskId: contract.taskId,
      decisionId: checkpoint.id,
      type: "action_failed",
      data: {
        decisionKind: checkpoint.kind,
        code: "AgentRuntimeInternalFailure",
        message: "Morph stopped the task after an internal runtime failure"
      },
      provenance: { trust: "policy", evidenceRefs: [] }
    });
    const updated = this.updateCheckpoint(latest, {
      status: "rejected",
      observationRefs: [...latest.observationRefs, observation.id]
    });
    const state = this.requireState(contract.taskId);
    this.saveState({
      ...state,
      status: "stopped",
      pendingDecisionId: undefined,
      updatedAt: this.nowIso()
    });
    this.stopTask(contract.taskId, "agent_runtime_internal_failure", "failed");
    return checkpointReceipt(updated);
  }

  private handleInputRequest(
    task: Task,
    decision: Extract<AgentDecision, { kind: "input_request" }>,
    checkpoint: AgentDecisionCheckpoint
  ): ProposalReceipt {
    this.updateTask(task, {
      controllerStatus: "waiting_for_input",
      context: {
        ...task.context,
        agentInputRequest: { title: decision.title, fields: decision.fields }
      }
    });
    const state = this.requireState(task.id);
    this.saveState({
      ...state,
      status: "waiting_for_input",
      pendingDecisionId: checkpoint.id,
      updatedAt: this.nowIso()
    });
    const updated = this.updateCheckpoint(checkpoint, { status: "waiting_for_input" });
    this.emit(task.id, "agent.input_required", {
      decisionId: checkpoint.id,
      title: decision.title,
      fields: decision.fields
    });
    return checkpointReceipt(updated);
  }

  private handleConnectionRequest(
    task: Task,
    decision: Extract<AgentDecision, { kind: "connection_request" }>,
    checkpoint: AgentDecisionCheckpoint
  ): ProposalReceipt {
    this.updateTask(task, {
      controllerStatus: "waiting_for_connection",
      context: {
        ...task.context,
        agentConnectionRequest: {
          connectionType: decision.connectionType,
          reason: decision.reason
        }
      }
    });
    const state = this.requireState(task.id);
    this.saveState({
      ...state,
      status: "waiting_for_connection",
      pendingDecisionId: checkpoint.id,
      updatedAt: this.nowIso()
    });
    const updated = this.updateCheckpoint(checkpoint, { status: "waiting_for_connection" });
    this.emit(task.id, "agent.connection_required", {
      decisionId: checkpoint.id,
      connectionType: decision.connectionType,
      reason: decision.reason
    });
    return checkpointReceipt(updated);
  }

  private handleHandoff(
    task: Task,
    decision: Extract<AgentDecision, { kind: "handoff_request" }>,
    checkpoint: AgentDecisionCheckpoint
  ): ProposalReceipt {
    this.stopTask(task.id, "agent_handoff_requested", "unverified", {
      handoffReason: decision.reason
    });
    const state = this.requireState(task.id);
    this.saveState({
      ...state,
      status: "stopped",
      pendingDecisionId: undefined,
      updatedAt: this.nowIso()
    });
    const updated = this.updateCheckpoint(checkpoint, { status: "completed" });
    this.emit(task.id, "agent.handoff_requested", {
      decisionId: checkpoint.id,
      reason: decision.reason
    });
    return checkpointReceipt(updated);
  }

  private handleCompletion(
    task: Task,
    contract: AgentExecutionContract,
    decision: Extract<AgentDecision, { kind: "completion_proposal" }>,
    checkpoint: AgentDecisionCheckpoint
  ): ProposalReceipt {
    validateJsonSchema(contract.outputSchema, decision.output, "completion output");
    const observations = this.db
      .list<AgentObservation>(ENTITY.observation)
      .map((entity) => {
        assertObservationIntegrity(entity.data);
        return entity.data;
      })
      .filter((observation) => observation.taskId === task.id);
    const byId = new Map(observations.map((observation) => [observation.id, observation]));
    const evidenceByAssertion = new Map(
      decision.assertionEvidence.map((item) => [item.assertion, item.observationRefs])
    );
    if (evidenceByAssertion.size !== decision.assertionEvidence.length) {
      throw new RuntimeError(400, "CompletionEvidenceInvalid", "Completion assertions must be unique");
    }
    for (const assertion of contract.successAssertions) {
      const refs = evidenceByAssertion.get(assertion);
      if (!refs?.length) {
        throw new RuntimeError(
          409,
          "CompletionAssertionUnverified",
          `Completion assertion has no observation evidence: ${assertion}`
        );
      }
      for (const ref of refs) {
        const observation = byId.get(ref);
        if (
          !observation ||
          observation.type !== "action_verified" ||
          observation.provenance.trust !== "morph_verified" ||
          observation.provenance.evidenceRefs.length === 0
        ) {
          throw new RuntimeError(
            409,
            "CompletionObservationUntrusted",
            `Observation ${ref} is not Morph-verified strong evidence`
          );
        }
      }
    }
    for (const item of decision.assertionEvidence) {
      if (!contract.successAssertions.includes(item.assertion)) {
        throw new RuntimeError(400, "CompletionAssertionNotContracted", "Completion contains an uncontracted assertion");
      }
    }
    const actionIntentIds = [...new Set(
      decision.assertionEvidence
        .flatMap((item) => item.observationRefs)
        .map((ref) => byId.get(ref)?.data.actionIntentId)
        .filter((id): id is string => typeof id === "string" && Boolean(id))
    )];
    const completionEvidenceRefs = [...new Set(
      decision.assertionEvidence
        .flatMap((item) => item.observationRefs)
        .flatMap((ref) => byId.get(ref)?.provenance.evidenceRefs ?? [])
    )];
    if (actionIntentIds.length === 0) {
      throw new RuntimeError(409, "CompletionEvidenceRequired", "Completion requires a verified action");
    }

    this.updateTask(task, {
      context: { ...task.context, agentOutput: cloneJsonRecord(decision.output) }
    });
    const completed = this.runtime.completeTaskWithReceipt(task.id, {
      summary: `Morph verified ${actionIntentIds.length} capability effect${actionIntentIds.length === 1 ? "" : "s"}; the Agent output is schema-valid and content-addressed`,
      actionIntentIds,
      artifactHashes: {
        agentCompletionDecision: checkpoint.decisionHash,
        agentCompletionCheckpoint: checkpoint.checkpointHash,
        agentCompletionOutput: sha256(decision.output),
        agentCompletionAssertions: sha256(decision.assertionEvidence)
      }
    });
    const observation = this.createObservation({
      taskId: task.id,
      decisionId: checkpoint.id,
      type: "task_completed",
      data: {
        receiptId: completed.receipt.id,
        outcomeStatus: completed.receipt.outcomeStatus,
        output: redactForAgent(decision.output)
      },
      provenance: {
        trust: "morph_verified",
        evidenceRefs: completionEvidenceRefs
      }
    });
    const state = this.requireState(task.id);
    this.saveState({
      ...state,
      status: "stopped",
      pendingDecisionId: undefined,
      updatedAt: this.nowIso()
    });
    const updated = this.updateCheckpoint(checkpoint, {
      status: "completed",
      observationRefs: [observation.id]
    });
    this.emit(task.id, "agent.task_completed", {
      decisionId: checkpoint.id,
      receiptId: completed.receipt.id,
      outcomeStatus: completed.receipt.outcomeStatus
    });
    return checkpointReceipt(updated);
  }

  private reconcilePendingActions(taskId: string): void {
    const contract = this.requireContract(taskId);
    const pending = this.db
      .list<AgentDecisionCheckpoint>(ENTITY.checkpoint)
      .map((entity) => entity.data)
      .filter(
        (checkpoint) =>
          checkpoint.taskId === taskId &&
          checkpoint.kind === "action_proposal" &&
          checkpoint.status === "waiting_for_approval" &&
          Boolean(checkpoint.actionIntentId)
      );
    for (const checkpoint of pending) {
      const outcome = this.runtime.getActionOutcome(taskId, checkpoint.actionIntentId!);
      const transition = this.actionObservationTransition(checkpoint, outcome);
      if (!transition) continue;
      this.db.transaction(() => {
        const current = this.db.get<AgentDecisionCheckpoint>(ENTITY.checkpoint, checkpoint.id)?.data;
        if (!current || current.status !== "waiting_for_approval") return;
        const observation = this.createObservation(transition.observation);
        this.updateCheckpoint(current, {
          status: "completed",
          observationRefs: [...current.observationRefs, observation.id]
        });
        const state = this.requireState(taskId);
        const rejected = observation.type === "approval_rejected";
        const denialCount = state.denialCount + (rejected ? 1 : 0);
        const denialExhausted = denialCount > contract.budgets.maxDenials;
        const stopped = outcome.task.controllerStatus === "stopped" || denialExhausted;
        this.saveState({
          ...state,
          status: stopped ? "stopped" : "waiting_for_proposal",
          denialCount,
          pendingDecisionId: undefined,
          updatedAt: this.nowIso()
        });
        if (denialExhausted && outcome.task.controllerStatus !== "stopped") {
          this.stopTask(taskId, "agent_denial_budget_exhausted", "unverified");
        }
      });
    }
  }

  private actionObservationTransition(
    checkpoint: AgentDecisionCheckpoint,
    outcome: RuntimeActionOutcome
  ):
    | { observation: ObservationDraft }
    | undefined {
    if (outcome.action.status === "succeeded") {
      const strongEvidence = outcome.evidence.filter((item) => item.strength === "strong");
      if (strongEvidence.length === 0) return undefined;
      return {
        observation: {
          taskId: outcome.task.id,
          decisionId: checkpoint.id,
          type: "action_verified",
          data: {
            actionIntentId: outcome.action.id,
            capabilityRef: outcome.action.capabilityRef,
            status: "verified",
            evidence: strongEvidence.map(({ id, label, strength }) => ({ id, label, strength }))
          },
          provenance: {
            trust: "morph_verified",
            invocationId: outcome.invocations[0]?.id,
            evidenceRefs: strongEvidence.map((item) => item.id)
          }
        }
      };
    }
    if (outcome.action.status === "rejected" || outcome.approval?.status === "rejected") {
      return {
        observation: {
          taskId: outcome.task.id,
          decisionId: checkpoint.id,
          type: "approval_rejected",
          data: {
            actionIntentId: outcome.action.id,
            capabilityRef: outcome.action.capabilityRef,
            status: "rejected"
          },
          provenance: { trust: "trusted_user", evidenceRefs: [] }
        }
      };
    }
    if (outcome.action.status === "failed" || outcome.action.status === "unknown") {
      return {
        observation: {
          taskId: outcome.task.id,
          decisionId: checkpoint.id,
          type: "action_failed",
          data: {
            actionIntentId: outcome.action.id,
            capabilityRef: outcome.action.capabilityRef,
            status: outcome.action.status,
            stopReason: outcome.task.stopReason ?? null
          },
          provenance: {
            trust: "provider_observed",
            invocationId: outcome.invocations[0]?.id,
            evidenceRefs: []
          }
        }
      };
    }
    return undefined;
  }

  private authorizeTask(
    taskId: string,
    authorizationHeader: string | undefined,
    scopes: readonly AgentTaskTokenScope[]
  ): AgentTaskTokenClaims {
    const taskEntity = this.db.get<Task>(ENTITY.task, taskId);
    if (!taskEntity || taskEntity.data.mode !== "agent") {
      throw new RuntimeError(404, "AgentTaskNotFound", `Agent task ${taskId} was not found`);
    }
    const task = taskEntity.data;
    const agent = asRecord(task.context.agent);
    return this.taskTokens.authenticateBearer(authorizationHeader, {
      taskId,
      contractId: task.contractId,
      contractRevision: task.contractRevision,
      ...(typeof agent.agentId === "string" ? { agentId: agent.agentId } : {}),
      workspaceId: taskEntity.workspaceId,
      requiredScopes: scopes
    });
  }

  private projectCapability(lock: AgentCapabilityLock, workspaceId: string): PlannerCapability {
    const definition = this.capabilities.getDefinition(lock.definitionId, workspaceId);
    const capabilityPackage = this.capabilities.getPackage(lock.packageId, workspaceId);
    const release = this.capabilities.getRelease(lock.releaseId, workspaceId);
    assertLockArtifacts(lock, definition, capabilityPackage, release);
    return {
      capabilityRef: `${lock.semanticId}@${lock.version}`,
      semanticId: lock.semanticId,
      version: lock.version,
      definitionId: lock.definitionId,
      packageId: lock.packageId,
      releaseId: lock.releaseId,
      contractHash: lock.contractHash,
      packageDigest: lock.packageDigest,
      description: definition.description,
      inputSchema: definition.inputSchema,
      outputSchema: definition.outputSchema,
      risk: definition.risk,
      maxCalls: lock.maxCalls
    };
  }

  private projectReadOutput(
    contract: AgentExecutionContract,
    capabilityRef: string,
    output: unknown
  ): unknown {
    const parsed = parseCapabilityRef(capabilityRef);
    const lock = contract.capabilityLock.find(
      (candidate) =>
        candidate.semanticId === parsed.semanticId &&
        (!parsed.version || candidate.version === parsed.version)
    );
    const definition = lock
      ? this.db.get<CapabilityDefinition>("capability_definition", lock.definitionId)?.data
      : undefined;
    if (!lock || !definition || definition.contractHash !== lock.contractHash) {
      throw new RuntimeError(409, "AgentCapabilityLockInvalid", "Read output capability lock is invalid");
    }
    try {
      validateJsonSchema(definition.outputSchema, output, "provider output");
      return redactValue(projectJsonBySchema(definition.outputSchema, output), 0);
    } catch (error) {
      return {
        outputRejected: true,
        reason: error instanceof RuntimeError ? error.code : "ProviderOutputInvalid",
        contentHash: sha256(output)
      };
    }
  }

  private assertDecisionContract(decision: AgentDecision, contract: AgentExecutionContract): void {
    if (contract.status !== "active") {
      throw new RuntimeError(409, "AgentContractInactive", "Agent execution contract is no longer active");
    }
    if (decision.contractRevision !== contract.revision || decision.contractHash !== contract.contractHash) {
      throw new RuntimeError(
        409,
        "AgentContractRevisionMismatch",
        "Agent decision does not match the active immutable contract"
      );
    }
    if (this.now().getTime() - Date.parse(contract.createdAt) > contract.budgets.maxDurationMs) {
      this.stopTask(contract.taskId, "agent_duration_budget_exhausted", "unverified");
      throw new RuntimeError(409, "AgentDurationBudgetExhausted", "Agent task duration budget is exhausted");
    }
  }

  private assertRuntimeBudget(state: AgentRuntimeState, contract: AgentExecutionContract): void {
    if (state.status === "waiting_for_approval" || state.status === "verifying") {
      throw new RuntimeError(409, "AgentDecisionPending", `Agent task is ${state.status}`);
    }
    if (state.status === "waiting_for_input" || state.status === "waiting_for_connection") {
      throw new RuntimeError(409, "AgentUserActionPending", `Agent task is ${state.status}`);
    }
    if (state.status === "stopped") {
      throw new RuntimeError(409, "AgentTaskStopped", "Agent task is stopped");
    }
    if (state.stepCount >= contract.budgets.maxSteps) {
      this.stopTask(contract.taskId, "agent_step_budget_exhausted", "unverified");
      throw new RuntimeError(409, "AgentStepBudgetExhausted", "Agent task step budget is exhausted");
    }
  }

  private createCheckpoint(
    taskId: string,
    decision: AgentDecision,
    decisionHash: string,
    idempotencyHash: string
  ): AgentDecisionCheckpoint {
    const base = {
      id: createId("agent_decision"),
      taskId,
      decisionSequence: decision.decisionSequence,
      idempotencyKey: decision.idempotencyKey,
      idempotencyHash,
      decisionHash,
      kind: decision.kind,
      status: "executing" as const,
      observationRefs: [] as readonly string[],
      createdAt: this.nowIso(),
      updatedAt: this.nowIso()
    };
    return { ...base, checkpointHash: sha256(base) };
  }

  private updateCheckpoint(
    checkpoint: AgentDecisionCheckpoint,
    changes: Partial<Omit<AgentDecisionCheckpoint, "id" | "taskId" | "checkpointHash" | "createdAt">>
  ): AgentDecisionCheckpoint {
    const { checkpointHash: _oldHash, ...current } = checkpoint;
    const base = {
      ...current,
      ...changes,
      updatedAt: this.nowIso()
    };
    const updated: AgentDecisionCheckpoint = { ...base, checkpointHash: sha256(base) };
    this.persistCheckpoint(updated);
    return updated;
  }

  private persistCheckpoint(checkpoint: AgentDecisionCheckpoint): void {
    assertCheckpointIntegrity(checkpoint);
    this.db.put(ENTITY.checkpoint, checkpoint.id, checkpoint, { status: checkpoint.status });
  }

  private findCheckpoint(taskId: string, idempotencyHash: string): AgentDecisionCheckpoint | undefined {
    const checkpoint = this.db
      .list<AgentDecisionCheckpoint>(ENTITY.checkpoint)
      .map((entity) => entity.data)
      .find((candidate) => candidate.taskId === taskId && candidate.idempotencyHash === idempotencyHash);
    if (checkpoint) assertCheckpointIntegrity(checkpoint);
    return checkpoint;
  }

  private createObservation(draft: ObservationDraft): AgentObservation {
    const data = redactForAgent(draft.data);
    const sequence = this.db
      .list<AgentObservation>(ENTITY.observation)
      .map((entity) => entity.data)
      .filter((item) => item.taskId === draft.taskId).length + 1;
    const base = {
      id: createId("agent_observation"),
      taskId: draft.taskId,
      sequence,
      ...(draft.decisionId ? { decisionId: draft.decisionId } : {}),
      type: draft.type,
      data,
      provenance: {
        trust: draft.provenance.trust,
        ...(draft.provenance.invocationId ? { invocationId: draft.provenance.invocationId } : {}),
        evidenceRefs: [...draft.provenance.evidenceRefs]
      },
      createdAt: this.nowIso()
    };
    const observation: AgentObservation = { ...base, observationHash: sha256(base) };
    this.db.put(ENTITY.observation, observation.id, observation, { status: observation.type });
    this.emit(draft.taskId, "agent.observation", {
      observationId: observation.id,
      sequence: observation.sequence,
      type: observation.type,
      data: observation.data,
      provenance: observation.provenance,
      observationHash: observation.observationHash
    });
    return observation;
  }

  private requireTask(taskId: string): Task {
    const task = this.db.get<Task>(ENTITY.task, taskId)?.data;
    if (!task || task.mode !== "agent") {
      throw new RuntimeError(404, "AgentTaskNotFound", `Agent task ${taskId} was not found`);
    }
    return task;
  }

  private requireContract(taskId: string): AgentExecutionContract {
    const task = this.requireTask(taskId);
    const contract = this.db.get<AgentExecutionContract>(ENTITY.contract, task.contractId)?.data;
    if (!contract || contract.taskId !== task.id || contract.mode !== "agent") {
      throw new RuntimeError(409, "AgentContractUnavailable", "Agent execution contract is unavailable");
    }
    if (contract.revision !== task.contractRevision || contract.contractHash !== task.contractHash) {
      throw new RuntimeError(409, "AgentContractRevisionMismatch", "Task and Agent contract do not match");
    }
    try {
      return assertAgentExecutionContractIntegrity(contract);
    } catch (error) {
      throw new RuntimeError(
        409,
        "AgentContractIntegrityInvalid",
        error instanceof Error ? error.message : "Agent execution contract integrity is invalid"
      );
    }
  }

  private requireState(taskId: string): AgentRuntimeState {
    const state = this.db.get<AgentRuntimeState>(ENTITY.state, taskId)?.data;
    if (!state) throw new RuntimeError(409, "AgentRuntimeStateUnavailable", "Agent runtime state is unavailable");
    return state;
  }

  private saveState(state: AgentRuntimeState): void {
    const workspaceId = this.db.get<Task>(ENTITY.task, state.taskId)?.workspaceId ?? "demo";
    const persisted = { ...state } as AgentRuntimeState & { pendingDecisionId?: string };
    if (persisted.pendingDecisionId === undefined) delete persisted.pendingDecisionId;
    this.db.put(ENTITY.state, state.taskId, persisted, { status: state.status, workspaceId });
  }

  private updateTask(task: Task, changes: Partial<Task>): Task {
    const next: Task = { ...task, ...changes, updatedAt: this.nowIso() };
    const workspaceId = this.db.get<Task>(ENTITY.task, task.id)?.workspaceId ?? "demo";
    this.db.put(ENTITY.task, task.id, next, { status: next.controllerStatus, workspaceId });
    return next;
  }

  private stopTask(
    taskId: string,
    stopReason: string,
    outcomeStatus: Task["outcomeStatus"],
    context?: Record<string, unknown>
  ): Task {
    const task = this.requireTask(taskId);
    if (task.controllerStatus === "stopped") return task;
    const stopped = this.updateTask(task, {
      controllerStatus: "stopped",
      outcomeStatus,
      stopReason,
      context: { ...task.context, ...(context ?? {}) }
    });
    this.emit(taskId, "agent.task_stopped", { outcomeStatus, stopReason });
    return stopped;
  }

  private emit(taskId: string, type: string, payload: Record<string, unknown>): void {
    this.db.appendEvent(taskId, type, redactForAgent(payload));
  }

  private nowIso(): string {
    return this.now().toISOString();
  }
}

interface ObservationDraft {
  taskId: string;
  decisionId?: string;
  type: AgentObservation["type"];
  data: Record<string, unknown>;
  provenance: {
    trust: AgentObservation["provenance"]["trust"];
    invocationId?: string;
    evidenceRefs: readonly string[];
  };
}

function buildCapabilityLock(
  allowlist: readonly string[],
  registry: readonly RegistryEntry[],
  budgets: AgentExecutionBudgets,
  policy: AgentRuntimeGateway["policy"]
): readonly AgentCapabilityLock[] {
  if (allowlist.length === 0) {
    throw new RuntimeError(400, "AgentCapabilityAllowlistEmpty", "capabilityAllowlist must not be empty");
  }
  if (allowlist.length > 16) {
    throw new RuntimeError(400, "AgentCapabilityAllowlistTooLarge", "capabilityAllowlist may contain at most 16 entries");
  }
  const selected = new Map<string, { entry: RegistryEntry; exposure: AgentCapabilityLock["exposure"] }>();
  const policyRefs = policy.allowedCapabilityRefs
    ? new Set(policy.allowedCapabilityRefs.map((ref) => {
        const parsed = parseCapabilityRef(ref);
        return parsed.version ? `${parsed.semanticId}@${parsed.version}` : parsed.semanticId;
      }))
    : undefined;
  for (const rawRef of allowlist) {
    const entry = resolveRegistryEntry(rawRef, registry);
    const key = `${entry.definition.semanticId}@${entry.definition.version}`;
    if (
      policyRefs &&
      !policyRefs.has(key) &&
      !policyRefs.has(entry.definition.semanticId)
    ) {
      throw new RuntimeError(403, "AgentCapabilityPolicyForbidden", `${key} is outside the bootstrap policy`);
    }
    if (!policy.allowedRisks.includes(entry.definition.risk)) {
      throw new RuntimeError(403, "AgentRiskPolicyForbidden", `${entry.definition.risk} is outside the bootstrap policy`);
    }
    if (selected.has(key)) {
      throw new RuntimeError(400, "AgentCapabilityAllowlistDuplicate", `Duplicate capability ${key}`);
    }
    selected.set(key, { entry, exposure: "agent" });
  }
  for (const selectedEntry of [...selected.values()]) {
    const definition = selectedEntry.entry.definition;
    if (definition.risk !== "reversible_write" && definition.risk !== "irreversible_write") continue;
    const verificationRef = definition.verification.capabilityRef;
    if (!verificationRef) {
      throw new RuntimeError(
        409,
        "VerificationCapabilityMissing",
        `Write capability ${definition.semanticId} has no verification capability`
      );
    }
    const verification = resolveRegistryEntry(verificationRef, registry);
    if (verification.definition.risk !== "read") {
      throw new RuntimeError(409, "VerificationCapabilityUnsafe", "Verification capability must be read-only");
    }
    const key = `${verification.definition.semanticId}@${verification.definition.version}`;
    if (!selected.has(key)) {
      selected.set(key, { entry: verification, exposure: "verification_only" });
    }
  }
  return Object.freeze(
    [...selected.values()]
      .map(({ entry, exposure }): AgentCapabilityLock => Object.freeze({
        semanticId: entry.definition.semanticId,
        version: entry.definition.version,
        definitionId: entry.definition.id,
        packageId: entry.package.id,
        releaseId: entry.release.id,
        contractHash: entry.definition.contractHash,
        packageDigest: entry.package.packageDigest,
        risk: entry.definition.risk,
        maxCalls:
          entry.definition.risk === "reversible_write" || entry.definition.risk === "irreversible_write"
            ? Math.max(1, budgets.maxWriteCalls)
            : Math.max(1, budgets.maxCalls),
        exposure
      }))
      .sort((left, right) => left.semanticId.localeCompare(right.semanticId))
  );
}

function resolveRegistryEntry(ref: string, registry: readonly RegistryEntry[]): RegistryEntry {
  if (typeof ref !== "string" || !ref.trim() || ref !== ref.trim() || ref.length > 160) {
    throw new RuntimeError(400, "AgentCapabilityRefInvalid", "Capability references must be non-empty and trimmed");
  }
  const parsed = parseCapabilityRef(ref);
  const candidates = registry.filter(
    (entry) =>
      entry.definition.semanticId === parsed.semanticId &&
      (!parsed.version || entry.definition.version === parsed.version)
  );
  candidates.sort((left, right) => compareSemver(right.definition.version, left.definition.version));
  const entry = candidates[0];
  if (!entry) {
    throw new RuntimeError(404, "AgentCapabilityUnavailable", `Active capability ${ref} was not found`);
  }
  return entry;
}

function parseCapabilityRef(ref: string): { semanticId: string; version?: string } {
  const at = ref.lastIndexOf("@");
  if (at <= 0) return { semanticId: ref };
  return { semanticId: ref.slice(0, at), version: ref.slice(at + 1) };
}

function resolveBudgets(
  input: Partial<AgentExecutionBudgets> | undefined,
  configuredCeiling: Partial<AgentExecutionBudgets> | undefined
): AgentExecutionBudgets {
  const budgets: AgentExecutionBudgets = {
    maxSteps: input?.maxSteps ?? DEFAULT_BUDGETS.maxSteps,
    maxCalls: input?.maxCalls ?? DEFAULT_BUDGETS.maxCalls,
    maxWriteCalls: input?.maxWriteCalls ?? DEFAULT_BUDGETS.maxWriteCalls,
    maxDenials: input?.maxDenials ?? DEFAULT_BUDGETS.maxDenials,
    maxDurationMs: input?.maxDurationMs ?? DEFAULT_BUDGETS.maxDurationMs
  };
  for (const key of Object.keys(budgets) as Array<keyof AgentExecutionBudgets>) {
    const value = budgets[key];
    const permitsZero = key === "maxWriteCalls" || key === "maxDenials";
    const ceiling = configuredCeiling?.[key] ?? MAX_BUDGETS[key];
    if (!Number.isSafeInteger(value) || value < (permitsZero ? 0 : 1) || value > ceiling) {
      throw new RuntimeError(400, "AgentBudgetInvalid", `${key} is outside the supported V1 range`);
    }
  }
  if (budgets.maxWriteCalls > budgets.maxCalls) {
    throw new RuntimeError(400, "AgentBudgetInvalid", "maxWriteCalls cannot exceed maxCalls");
  }
  return Object.freeze(budgets);
}

function taskCreationIdempotencyContext(
  principal: AgentPrincipal,
  request: CreateAgentTaskRequest
): AgentTaskCreationIdempotencyContext | undefined {
  if (!request.idempotencyKey) return undefined;
  const { idempotencyKey, ...requestWithoutKey } = request;
  return {
    idempotencyHash: sha256({
      agentId: principal.agentId,
      workspaceId: principal.workspaceId,
      idempotencyKey
    }),
    requestHash: sha256(requestWithoutKey)
  };
}

function parseCreateTaskRequest(value: unknown): CreateAgentTaskRequest {
  assertBoundedJson(value);
  const record = requirePlainRecord(value, "Agent task request");
  assertExactKeys(record, [
    "idempotencyKey",
    "goal",
    "input",
    "constraints",
    "capabilityAllowlist",
    "budgets",
    "outputSchema",
    "successAssertions",
    "minimumEvidenceStrength"
  ]);
  const goal = boundedString(record.goal, "goal", 1, 1_000);
  if (!Array.isArray(record.capabilityAllowlist)) {
    throw new RuntimeError(400, "InvalidAgentTaskRequest", "capabilityAllowlist must be an array");
  }
  const capabilityAllowlist = record.capabilityAllowlist.map((item) =>
    boundedString(item, "capabilityAllowlist[]", 1, 160)
  );
  const budgets = record.budgets === undefined
    ? undefined
    : parseBudgetRequest(requirePlainRecord(record.budgets, "budgets"));
  const assertions = record.successAssertions === undefined
    ? undefined
    : parseStringArray(record.successAssertions, "successAssertions", 1, 16, 500);
  return {
    ...(record.idempotencyKey !== undefined
      ? { idempotencyKey: boundedString(record.idempotencyKey, "idempotencyKey", 1, 128) }
      : {}),
    goal,
    capabilityAllowlist,
    ...(record.input !== undefined ? { input: cloneJsonRecord(requirePlainRecord(record.input, "input")) } : {}),
    ...(record.constraints !== undefined
      ? { constraints: cloneJsonRecord(requirePlainRecord(record.constraints, "constraints")) }
      : {}),
    ...(budgets ? { budgets } : {}),
    ...(record.outputSchema !== undefined
      ? { outputSchema: cloneJsonRecord(requirePlainRecord(record.outputSchema, "outputSchema")) }
      : {}),
    ...(assertions ? { successAssertions: assertions } : {}),
    ...(record.minimumEvidenceStrength !== undefined
      ? { minimumEvidenceStrength: boundedString(record.minimumEvidenceStrength, "minimumEvidenceStrength", 1, 16) as "strong" | "medium" | "weak" }
      : {})
  };
}

function parseBudgetRequest(record: Record<string, unknown>): Partial<AgentExecutionBudgets> {
  assertExactKeys(record, ["maxSteps", "maxCalls", "maxWriteCalls", "maxDenials", "maxDurationMs"]);
  const result: Record<string, number> = {};
  for (const key of Object.keys(record) as Array<keyof AgentExecutionBudgets>) {
    const value = record[key];
    if (typeof value !== "number") throw new RuntimeError(400, "AgentBudgetInvalid", `${key} must be a number`);
    result[key] = value;
  }
  return result as Partial<AgentExecutionBudgets>;
}

function parseAgentDecision(value: unknown): AgentDecision {
  assertBoundedJson(value);
  const record = requirePlainRecord(value, "Agent decision");
  const kind = boundedString(record.kind, "kind", 1, 64) as AgentDecision["kind"];
  const baseKeys = ["kind", "idempotencyKey", "decisionSequence", "contractRevision", "contractHash"];
  const base = {
    idempotencyKey: boundedString(record.idempotencyKey, "idempotencyKey", 1, 128),
    decisionSequence: positiveInteger(record.decisionSequence, "decisionSequence"),
    contractRevision: positiveInteger(record.contractRevision, "contractRevision"),
    contractHash: boundedString(record.contractHash, "contractHash", 71, 71)
  };
  if (!/^sha256:[a-f0-9]{64}$/.test(base.contractHash)) {
    throw new RuntimeError(400, "InvalidAgentDecision", "contractHash must be a sha256 hash");
  }
  switch (kind) {
    case "action_proposal":
      assertExactKeys(record, [...baseKeys, "capabilityRef", "input", "rationaleSummary"]);
      return {
        ...base,
        kind,
        capabilityRef: boundedString(record.capabilityRef, "capabilityRef", 1, 160),
        input: cloneJsonRecord(requirePlainRecord(record.input, "input")),
        ...(record.rationaleSummary !== undefined
          ? { rationaleSummary: boundedString(record.rationaleSummary, "rationaleSummary", 1, 500) }
          : {})
      };
    case "input_request": {
      assertExactKeys(record, [...baseKeys, "title", "fields"]);
      if (!Array.isArray(record.fields) || record.fields.length === 0 || record.fields.length > 16) {
        throw new RuntimeError(400, "InvalidAgentDecision", "fields must contain 1 to 16 entries");
      }
      return {
        ...base,
        kind,
        title: boundedString(record.title, "title", 1, 200),
        fields: record.fields.map((item) => {
          const field = requirePlainRecord(item, "field");
          assertExactKeys(field, ["name", "schema"]);
          return {
            name: boundedString(field.name, "field.name", 1, 80),
            schema: cloneJsonRecord(requirePlainRecord(field.schema, "field.schema"))
          };
        })
      };
    }
    case "connection_request":
      assertExactKeys(record, [...baseKeys, "connectionType", "reason"]);
      return {
        ...base,
        kind,
        connectionType: boundedString(record.connectionType, "connectionType", 1, 120),
        reason: boundedString(record.reason, "reason", 1, 500)
      };
    case "handoff_request":
      assertExactKeys(record, [...baseKeys, "reason"]);
      return { ...base, kind, reason: boundedString(record.reason, "reason", 1, 500) };
    case "completion_proposal": {
      assertExactKeys(record, [...baseKeys, "output", "assertionEvidence"]);
      if (!Array.isArray(record.assertionEvidence) || record.assertionEvidence.length === 0 || record.assertionEvidence.length > 16) {
        throw new RuntimeError(400, "InvalidAgentDecision", "assertionEvidence must contain 1 to 16 entries");
      }
      return {
        ...base,
        kind,
        output: cloneJsonRecord(requirePlainRecord(record.output, "output")),
        assertionEvidence: record.assertionEvidence.map((item) => {
          const evidence = requirePlainRecord(item, "assertionEvidence[]");
          assertExactKeys(evidence, ["assertion", "observationRefs"]);
          return {
            assertion: boundedString(evidence.assertion, "assertion", 1, 500),
            observationRefs: parseStringArray(evidence.observationRefs, "observationRefs", 1, 32, 160)
          };
        })
      };
    }
    default:
      throw new RuntimeError(400, "InvalidAgentDecision", `Unsupported Agent decision kind: ${kind}`);
  }
}

function assertCheckpointIntegrity(checkpoint: AgentDecisionCheckpoint): void {
  const { checkpointHash, ...base } = checkpoint;
  if (checkpointHash !== sha256(base)) {
    throw new RuntimeError(409, "AgentCheckpointIntegrityInvalid", "Agent decision checkpoint integrity is invalid");
  }
}

function assertObservationIntegrity(observation: AgentObservation): void {
  const { observationHash, ...base } = observation;
  if (observationHash !== sha256(base)) {
    throw new RuntimeError(409, "AgentObservationIntegrityInvalid", "Agent observation integrity is invalid");
  }
}

function checkpointReceipt(checkpoint: AgentDecisionCheckpoint): ProposalReceipt {
  assertCheckpointIntegrity(checkpoint);
  return {
    decisionId: checkpoint.id,
    taskId: checkpoint.taskId,
    status: checkpoint.status,
    checkpointHash: checkpoint.checkpointHash,
    ...(checkpoint.observationRefs.length ? { observationRefs: checkpoint.observationRefs } : {})
  };
}

function assertLockArtifacts(
  lock: AgentCapabilityLock,
  definition: CapabilityDefinition,
  capabilityPackage: CapabilityPackage,
  release: CapabilityRelease
): void {
  if (
    definition.id !== lock.definitionId ||
    definition.semanticId !== lock.semanticId ||
    definition.version !== lock.version ||
    definition.contractHash !== lock.contractHash ||
    definition.contractHash !== definitionContractHash(definition) ||
    definition.status !== "published" ||
    capabilityPackage.id !== lock.packageId ||
    capabilityPackage.definitionId !== definition.id ||
    capabilityPackage.packageDigest !== lock.packageDigest ||
    capabilityPackage.packageDigest !== capabilityPackageDigest(capabilityPackage) ||
    capabilityPackage.status !== "published" ||
    release.id !== lock.releaseId ||
    release.definitionId !== definition.id ||
    release.packageId !== capabilityPackage.id ||
    release.status !== "active"
  ) {
    throw new RuntimeError(409, "AgentCapabilityLockInvalid", `Capability lock ${lock.semanticId} was modified`);
  }
}

function definitionContractHash(definition: CapabilityDefinition): string {
  return sha256({
    semanticId: definition.semanticId,
    version: definition.version,
    name: definition.name,
    description: definition.description,
    inputSchema: definition.inputSchema,
    outputSchema: definition.outputSchema,
    risk: definition.risk,
    approvalPolicy: definition.approvalPolicy,
    auth: definition.auth,
    verification: definition.verification,
    sourceId: definition.sourceId
  });
}

function compareSemver(left: string, right: string): number {
  const leftParts = left.split(".").map((part) => Number.parseInt(part, 10));
  const rightParts = right.split(".").map((part) => Number.parseInt(part, 10));
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length, 3); index += 1) {
    const delta = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (delta !== 0) return delta;
  }
  return left.localeCompare(right);
}

function validateJsonSchema(schema: Readonly<Record<string, unknown>>, value: unknown, path: string): void {
  const type = schema.type;
  if (type === "object") {
    const object = requirePlainRecord(value, path);
    const properties = asRecord(schema.properties);
    const required = Array.isArray(schema.required)
      ? schema.required.filter((item): item is string => typeof item === "string")
      : [];
    for (const key of required) {
      if (!Object.prototype.hasOwnProperty.call(object, key)) {
        throw new RuntimeError(400, "AgentSchemaValidationFailed", `${path}.${key} is required`);
      }
    }
    if (schema.additionalProperties === false) {
      for (const key of Object.keys(object)) {
        if (!Object.prototype.hasOwnProperty.call(properties, key)) {
          throw new RuntimeError(400, "AgentSchemaValidationFailed", `${path}.${key} is not allowed`);
        }
      }
    }
    for (const [key, childSchema] of Object.entries(properties)) {
      if (object[key] !== undefined && isPlainRecord(childSchema)) {
        validateJsonSchema(childSchema, object[key], `${path}.${key}`);
      }
    }
    return;
  }
  if (type === "array") {
    if (!Array.isArray(value)) throw new RuntimeError(400, "AgentSchemaValidationFailed", `${path} must be an array`);
    if (isPlainRecord(schema.items)) {
      value.forEach((item, index) => validateJsonSchema(schema.items as Record<string, unknown>, item, `${path}[${index}]`));
    }
    return;
  }
  if (type === "string" && typeof value !== "string") {
    throw new RuntimeError(400, "AgentSchemaValidationFailed", `${path} must be a string`);
  }
  if (type === "number" && (typeof value !== "number" || !Number.isFinite(value))) {
    throw new RuntimeError(400, "AgentSchemaValidationFailed", `${path} must be a number`);
  }
  if (type === "integer" && !Number.isSafeInteger(value)) {
    throw new RuntimeError(400, "AgentSchemaValidationFailed", `${path} must be an integer`);
  }
  if (type === "boolean" && typeof value !== "boolean") {
    throw new RuntimeError(400, "AgentSchemaValidationFailed", `${path} must be a boolean`);
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((candidate) => Object.is(candidate, value))) {
    throw new RuntimeError(400, "AgentSchemaValidationFailed", `${path} is not an allowed value`);
  }
}

function projectJsonBySchema(schema: Readonly<Record<string, unknown>>, value: unknown): unknown {
  if (schema.type === "object" && isPlainRecord(value)) {
    const properties = asRecord(schema.properties);
    return Object.fromEntries(
      Object.entries(properties)
        .filter(([key]) => Object.prototype.hasOwnProperty.call(value, key))
        .map(([key, childSchema]) => [
          key,
          isPlainRecord(childSchema) ? projectJsonBySchema(childSchema, value[key]) : value[key]
        ])
    );
  }
  if (schema.type === "array" && Array.isArray(value)) {
    return value.slice(0, 256).map((item) =>
      isPlainRecord(schema.items) ? projectJsonBySchema(schema.items, item) : item
    );
  }
  return value;
}

function redactForAgent(value: unknown): Record<string, unknown> {
  const redacted = redactValue(value, 0);
  const record = isPlainRecord(redacted) ? redacted : { value: redacted };
  const serialized = JSON.stringify(record);
  if (Buffer.byteLength(serialized, "utf8") <= 64 * 1024) return record;
  return { truncated: true, contentHash: sha256(record), byteLength: Buffer.byteLength(serialized, "utf8") };
}

function redactValue(value: unknown, depth: number): unknown {
  if (depth > 10) return "[max-depth]";
  if (value === null || typeof value === "boolean") return value;
  if (typeof value === "string") {
    return /(?:\bBearer\s+[A-Za-z0-9._~-]{8,}|\b(?:sk|pk|key)_[A-Za-z0-9_-]{12,})/i.test(value)
      ? "[redacted-secret]"
      : value;
  }
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return value.slice(0, 256).map((item) => redactValue(item, depth + 1));
  if (!isPlainRecord(value)) return "[unsupported-value]";
  const result: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value).slice(0, 256)) {
    if (/(authorization|cookie|credential|password|secret|token|signature|permit|connectionhandle|api.?key|private.?key|session)/i.test(key)) {
      result[key] = "[redacted]";
    } else {
      result[key] = redactValue(item, depth + 1);
    }
  }
  return result;
}

function assertBoundedJson(value: unknown): void {
  let json: string;
  try {
    json = JSON.stringify(value);
  } catch {
    throw new RuntimeError(400, "InvalidAgentJson", "Agent payload must be valid JSON");
  }
  if (Buffer.byteLength(json, "utf8") > MAX_AGENT_JSON_BYTES) {
    throw new RuntimeError(413, "AgentPayloadTooLarge", "Agent payload exceeds the 128 KiB protocol limit");
  }
  inspectJson(value, 0);
}

function inspectJson(value: unknown, depth: number): void {
  if (depth > 12) throw new RuntimeError(400, "InvalidAgentJson", "Agent payload exceeds maximum nesting depth");
  if (value === null || typeof value === "string" || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new RuntimeError(400, "InvalidAgentJson", "Agent payload contains a non-finite number");
    return;
  }
  if (Array.isArray(value)) {
    if (value.length > 512) throw new RuntimeError(400, "InvalidAgentJson", "Agent payload array is too large");
    value.forEach((item) => inspectJson(item, depth + 1));
    return;
  }
  if (!isPlainRecord(value)) throw new RuntimeError(400, "InvalidAgentJson", "Agent payload contains a non-JSON value");
  const entries = Object.entries(value);
  if (entries.length > 256) throw new RuntimeError(400, "InvalidAgentJson", "Agent payload object has too many fields");
  for (const [key, item] of entries) {
    if (["__proto__", "prototype", "constructor"].includes(key)) {
      throw new RuntimeError(400, "InvalidAgentJson", `Agent payload contains forbidden key ${key}`);
    }
    inspectJson(item, depth + 1);
  }
}

function cloneJsonRecord(value: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

function requirePlainRecord(value: unknown, field: string): Record<string, unknown> {
  if (!isPlainRecord(value)) throw new RuntimeError(400, "InvalidAgentRequest", `${field} must be an object`);
  return value;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function asRecord(value: unknown): Record<string, unknown> {
  return isPlainRecord(value) ? value : {};
}

function assertExactKeys(record: Record<string, unknown>, allowed: readonly string[]): void {
  const allowedSet = new Set(allowed);
  const unexpected = Object.keys(record).filter((key) => !allowedSet.has(key));
  if (unexpected.length) {
    throw new RuntimeError(400, "InvalidAgentRequest", `Unexpected field: ${unexpected[0]}`);
  }
}

function boundedString(value: unknown, field: string, min: number, max: number): string {
  if (typeof value !== "string" || value !== value.trim() || value.length < min || value.length > max) {
    throw new RuntimeError(400, "InvalidAgentRequest", `${field} must contain ${min} to ${max} trimmed characters`);
  }
  return value;
}

function positiveInteger(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || (value as number) <= 0) {
    throw new RuntimeError(400, "InvalidAgentRequest", `${field} must be a positive integer`);
  }
  return value as number;
}

function parseStringArray(
  value: unknown,
  field: string,
  min: number,
  max: number,
  itemMax: number
): string[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) {
    throw new RuntimeError(400, "InvalidAgentRequest", `${field} must contain ${min} to ${max} entries`);
  }
  return value.map((item) => boundedString(item, `${field}[]`, 1, itemMax));
}

function parseCursor(cursor: string | undefined): number {
  if (!cursor) return 0;
  if (!/^\d{1,16}$/.test(cursor)) throw new RuntimeError(400, "AgentCursorInvalid", "Event cursor is invalid");
  const value = Number(cursor);
  if (!Number.isSafeInteger(value) || value < 0) throw new RuntimeError(400, "AgentCursorInvalid", "Event cursor is invalid");
  return value;
}

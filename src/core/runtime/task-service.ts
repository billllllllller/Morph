import { timingSafeEqual } from "node:crypto";
import type {
  ApprovalRequest,
  CapabilityDefinition,
  CapabilityPackage,
  CapabilityRelease,
  Receipt,
  ReleaseBundle,
  Task,
  TaskEvent,
  WorkflowNode,
  WorkflowPackage
} from "../../shared/contracts.js";
import { sha256, signHmac } from "../lib/hash.js";
import { createId } from "../lib/ids.js";
import type { MorphDatabase, StoredEvent } from "../storage/database.js";
import { DemoCalendarProvider } from "./demo-calendar.js";
import { RuntimeError, UnknownProviderOutcomeError } from "./errors.js";
import { capabilityPackageDigest } from "../capability/openapi.js";
import {
  assertConnectionBinding,
  capabilityExecutionBinding,
  DemoCalendarAdapter,
  DemoCalendarConnectionResolver,
  StaticProviderAdapterRegistry,
  type CapabilityExecutionBinding,
  type ConnectionBinding,
  type ConnectionResolver,
  type OpaqueConnectionHandle,
  type ProviderAdapterRegistry,
  type ProviderVerificationResult
} from "./provider-adapter.js";
import type {
  ActionExecutionPermit,
  ActionIntent,
  ApprovalPresenceChallenge,
  CompleteTaskWithReceiptInput,
  ExecutionContract,
  ExecutionPermit,
  Invocation,
  ReadExecutionPermit,
  ResolvedActionSnapshot,
  ResolvedInvocationSnapshot,
  ResolvedReadSnapshot,
  ResolvedVerificationSnapshot,
  RuntimeActionOutcome,
  RuntimeActionSubmission,
  RuntimeBudgetLedger,
  RuntimeCapabilityLockEntry,
  RuntimeEvidence,
  RuntimeExecutionContract,
  SubmitRuntimeActionInput,
  VerificationExecutionPermit,
  VerificationIntent,
  VerificationPlanSnapshot,
  VerificationRun,
  WorkflowNodeRun
} from "./types.js";
import {
  DemoGithubCapabilityAdapter,
  DemoTripCapabilityAdapter
} from "./demo-capability-adapters.js";

export interface CreateWorkflowTaskInput {
  goal?: string;
  runtimePreference?: "auto" | "workflow" | "agent";
  releaseBundleId?: string;
  workflowId?: string;
  input?: Record<string, unknown>;
  constraints?: Record<string, unknown>;
}

export interface ApprovalDecisionInput {
  decision: "approve" | "reject";
  snapshotId: string;
  snapshotHash: string;
  previewHash: string;
  userPresenceToken: string;
}

export interface TaskDetails {
  task: Task;
  contract: RuntimeExecutionContract;
  approvals: ApprovalRequest[];
}

export interface TaskServiceOptions {
  permitSecret?: string;
  now?: () => Date;
  calendarProvider?: DemoCalendarProvider;
  providerAdapterRegistry?: ProviderAdapterRegistry;
  connectionResolver?: ConnectionResolver;
}

interface RawInvocationResult {
  invocation: Invocation;
  output: unknown;
}

const ENTITY = {
  task: "task",
  contract: "execution_contract",
  nodeRun: "workflow_node_run",
  actionIntent: "action_intent",
  verificationPlan: "verification_plan_snapshot",
  resolvedSnapshot: "resolved_invocation_snapshot",
  approval: "approval_request",
  permit: "execution_permit",
  invocation: "invocation",
  verificationIntent: "verification_intent",
  verificationRun: "verification_run",
  evidence: "evidence",
  receipt: "receipt",
  budget: "budget_ledger",
  presenceChallenge: "approval_presence_challenge"
} as const;

export class TaskService {
  private readonly now: () => Date;
  private readonly permitSecret: string;
  private readonly providerAdapters: ProviderAdapterRegistry;
  private readonly connectionResolver: ConnectionResolver;
  readonly calendar: DemoCalendarProvider;

  constructor(
    private readonly db: MorphDatabase,
    options: TaskServiceOptions = {}
  ) {
    this.now = options.now ?? (() => new Date());
    this.permitSecret = options.permitSecret ?? process.env.MORPH_PERMIT_SECRET ?? "morph-demo-permit-secret";
    this.calendar = options.calendarProvider ?? new DemoCalendarProvider(db, this.now);
    this.providerAdapters =
      options.providerAdapterRegistry ??
      new StaticProviderAdapterRegistry([
        new DemoCalendarAdapter(this.calendar),
        new DemoTripCapabilityAdapter(),
        new DemoGithubCapabilityAdapter()
      ]);
    this.connectionResolver = options.connectionResolver ?? new DemoCalendarConnectionResolver();
  }

  createTask(request: CreateWorkflowTaskInput): { task: Task; contract: ExecutionContract } {
    if (request.runtimePreference === "agent") {
      throw new RuntimeError(
        501,
        "AGENT_NOT_CONFIGURED",
        "External Agent integration is reserved but not configured in Morph V1"
      );
    }

    const bundle = this.resolveReleaseBundle(request.releaseBundleId, request.workflowId);
    const workflow = this.requireEntity<WorkflowPackage>("workflow_package", bundle.workflowPackageId, "WorkflowNotFound");
    this.assertReleaseBundleIntegrity(bundle);
    this.assertWorkflowPackageIntegrity(workflow.data);
    if (workflow.data.packageHash !== bundle.workflowPackageHash) {
      throw new RuntimeError(409, "ReleaseBundleHashMismatch", "Release bundle does not match its workflow package");
    }

    const now = this.nowIso();
    const taskId = createId("task");
    const contractId = createId("contract");
    const input = this.asRecord(request.input);
    this.validateWorkflowInput(workflow.data.inputSchema, input);
    const goal = request.goal ?? workflow.data.description;
    const constraints = this.asRecord(request.constraints);
    if (
      typeof constraints.maxBudget === "number" &&
      typeof input.budget === "number" &&
      input.budget > constraints.maxBudget
    ) {
      throw new RuntimeError(400, "TaskConstraintViolated", "Task budget exceeds the contracted maximum", {
        budget: input.budget,
        maxBudget: constraints.maxBudget
      });
    }
    const contractBase = {
      id: contractId,
      revision: 1,
      mode: "workflow" as const,
      taskId,
      status: "active" as const,
      releaseBundleId: bundle.id,
      releaseBundleHash: bundle.releaseHash,
      workflowPackageId: workflow.data.id,
      workflowPackageHash: workflow.data.packageHash,
      goal,
      constraints,
      input,
      nodes: workflow.data.nodes,
      capabilityLock: workflow.data.capabilityLock,
      outputSchema: workflow.data.outputSchema,
      successAssertions: workflow.data.successAssertions,
      createdAt: now
    };
    const contract: ExecutionContract = {
      ...contractBase,
      contractHash: sha256(contractBase)
    };
    const firstNode = workflow.data.nodes.find((node) => node.dependsOn.length === 0);
    const task: Task = {
      id: taskId,
      mode: "workflow",
      releaseBundleId: bundle.id,
      controllerStatus: "ready",
      outcomeStatus: "pending",
      input,
      context: {
        goal,
        constraints,
        nodeStates: {},
        nodeOutputs: {}
      },
      ...(firstNode ? { currentNodeId: firstNode.id } : {}),
      contractId,
      contractRevision: 1,
      contractHash: contract.contractHash,
      approvalIds: [],
      createdAt: now,
      updatedAt: now
    };

    this.db.transaction(() => {
      this.db.put(ENTITY.contract, contract.id, contract, { status: contract.status });
      this.db.put(ENTITY.task, task.id, task, { status: task.controllerStatus });
    });
    this.emit(task.id, "task.created", { task });
    this.emit(task.id, "contract.created", {
      contractId: contract.id,
      revision: contract.revision,
      contractHash: contract.contractHash,
      releaseBundleId: bundle.id
    });
    return { task, contract };
  }

  /**
   * Registers a Gateway-created Agent task without letting the Gateway write
   * runtime entities directly. The complete contract remains extensible, but
   * its hash, task binding and every capability lock are verified here.
   */
  registerAgentTask(
    task: Task,
    contract: RuntimeExecutionContract,
    workspaceId = "demo"
  ): TaskDetails {
    if (task.mode !== "agent" || contract.mode !== "agent") {
      throw new RuntimeError(400, "AgentTaskModeInvalid", "Only Agent-mode tasks can use this registration hook");
    }
    if (
      task.id !== contract.taskId ||
      task.contractId !== contract.id ||
      task.contractRevision !== contract.revision ||
      task.contractHash !== contract.contractHash
    ) {
      throw new RuntimeError(409, "AgentTaskContractMismatch", "Agent task and execution contract do not match");
    }
    if (
      task.controllerStatus !== "ready" ||
      task.outcomeStatus !== "pending" ||
      task.approvalIds.length !== 0 ||
      task.receiptId ||
      contract.status !== "active"
    ) {
      throw new RuntimeError(409, "AgentTaskInitialStateInvalid", "Agent task is not in a clean initial state");
    }
    this.assertContractIntegrity(contract);
    if (this.db.get(ENTITY.task, task.id) || this.db.get(ENTITY.contract, contract.id)) {
      throw new RuntimeError(409, "AgentTaskAlreadyExists", "Agent task or contract already exists");
    }
    if (contract.capabilityLock.length === 0) {
      throw new RuntimeError(400, "AgentCapabilityLockEmpty", "Agent execution contract must lock at least one capability");
    }
    const semanticIds = new Set<string>();
    for (const lock of contract.capabilityLock) {
      if (semanticIds.has(lock.semanticId)) {
        throw new RuntimeError(400, "AgentCapabilityLockDuplicate", `Duplicate lock for ${lock.semanticId}`);
      }
      semanticIds.add(lock.semanticId);
      this.resolveLockedCapability(lock.semanticId, contract.capabilityLock);
      if (lock.exposure !== "agent" && lock.exposure !== "verification_only") {
        throw new RuntimeError(400, "AgentCapabilityExposureInvalid", `Invalid exposure for ${lock.semanticId}`);
      }
      if (!Number.isSafeInteger(lock.maxCalls) || (lock.maxCalls ?? 0) <= 0) {
        throw new RuntimeError(400, "AgentCapabilityBudgetInvalid", `Invalid maxCalls for ${lock.semanticId}`);
      }
    }
    const budgets = (contract as unknown as {
      budgets?: { maxCalls?: number; maxWriteCalls?: number };
    }).budgets;
    if (
      !budgets ||
      !Number.isSafeInteger(budgets.maxCalls) ||
      (budgets.maxCalls ?? 0) <= 0 ||
      !Number.isSafeInteger(budgets.maxWriteCalls) ||
      (budgets.maxWriteCalls ?? 0) < 0 ||
      (budgets.maxWriteCalls ?? 0) > (budgets.maxCalls ?? 0)
    ) {
      throw new RuntimeError(400, "AgentActionBudgetInvalid", "Agent action-call budgets are invalid");
    }

    this.db.transaction(() => {
      this.db.put(ENTITY.contract, contract.id, contract, { status: contract.status, workspaceId });
      this.db.put(ENTITY.task, task.id, task, { status: task.controllerStatus, workspaceId });
    });
    this.emit(task.id, "task.created", { task });
    this.emit(task.id, "contract.created", {
      contractId: contract.id,
      revision: contract.revision,
      contractHash: contract.contractHash,
      mode: "agent"
    });
    return { task, contract, approvals: [] };
  }

  /**
   * The sole public capability execution entry point. Reads receive an
   * integrity-bound one-shot permit immediately. Writes stop at an immutable
   * preview and trusted-host approval; provider execution never occurs here.
   */
  submitAction(input: SubmitRuntimeActionInput): RuntimeActionSubmission {
    const task = this.convergeExpiredApprovalState(input.taskId);
    const contract = this.requireRuntimeContract(task);
    this.assertActiveContract(task, contract.id, contract.revision, contract.contractHash);
    this.assertActionSource(task, contract, input.source);
    this.assertActionRequestStrings(input);
    const canonicalInput = this.asRecord(input.canonicalInput);
    const semanticId = this.semanticId(input.capabilityRef);
    const requestHash = this.actionRequestHash({ ...input, capabilityRef: input.capabilityRef.trim(), canonicalInput });
    const existing = this.db
      .list<ActionIntent>(ENTITY.actionIntent)
      .map((entity) => entity.data)
      .find((action) => action.taskId === task.id && action.idempotencyKey === input.idempotencyKey);
    if (existing) {
      if (existing.requestHash !== requestHash) {
        throw new RuntimeError(409, "ActionIdempotencyConflict", "Idempotency key was reused for a different action");
      }
      return this.replayActionSubmission(task, existing);
    }
    if (task.controllerStatus === "stopped") {
      throw new RuntimeError(409, "TaskStopped", "A stopped task cannot accept actions");
    }
    if (task.controllerStatus === "waiting_for_approval" || task.controllerStatus === "verifying") {
      throw new RuntimeError(409, "TaskActionPending", `Task is ${task.controllerStatus}`);
    }

    const lock = contract.capabilityLock.find((entry) => entry.semanticId === semanticId);
    if (!lock) {
      throw new RuntimeError(403, "CapabilityNotAllowed", `${semanticId} is not in the active execution contract`);
    }
    if (input.source.kind === "agent_decision" && lock.exposure === "verification_only") {
      throw new RuntimeError(403, "CapabilityVerificationOnly", `${semanticId} is reserved for Morph verification`);
    }
    const resolved = this.resolveLockedCapabilityRef(input.capabilityRef, contract.capabilityLock);
    if (resolved.definition.risk === "local_transform") {
      throw new RuntimeError(400, "CapabilityRiskUnsupported", "Local transforms do not use provider execution permits");
    }
    this.assertActionBudgetAvailable(task, contract, semanticId, resolved.definition.risk);
    const schemaInput =
      input.source.kind === "workflow_node" && canonicalInput.simulateUnknownAfterCreate === true
        ? Object.fromEntries(
            Object.entries(canonicalInput).filter(([key]) => key !== "simulateUnknownAfterCreate")
          )
        : canonicalInput;
    this.validateCapabilityInput(resolved.definition.inputSchema, schemaInput);
    const adapter = this.providerAdapters.resolve(resolved);
    const connection = this.planConnection(resolved, task, canonicalInput);
    adapter.validateInput({ capability: resolved, input: canonicalInput, connection });

    const now = this.nowIso();
    const isRead = resolved.definition.risk === "read";
    if (isRead && resolved.definition.approvalPolicy !== "none") {
      throw new RuntimeError(409, "CapabilityPolicyInvalid", "Read capability unexpectedly requires user approval");
    }
    if (!isRead && resolved.definition.approvalPolicy !== "preview_and_confirm") {
      throw new RuntimeError(409, "CapabilityPolicyInvalid", "Write capability must require preview and confirmation");
    }
    const expectedEffect = isRead
      ? {
          provider: resolved.package.provider,
          operation: "read",
          capabilityRef: `${resolved.definition.semanticId}@${resolved.definition.version}`,
          targetAccount: connection.targetAccountRef
        }
      : adapter.previewEffect({ capability: resolved, input: canonicalInput, connection });
    const actionBase = {
      id: createId("action"),
      taskId: task.id,
      source: input.source,
      contractId: contract.id,
      contractRevision: contract.revision,
      contractHash: contract.contractHash,
      capabilityRef: `${resolved.definition.semanticId}@${resolved.definition.version}`,
      canonicalInput,
      expectedEffect,
      rationaleSummary: input.rationaleSummary.trim(),
      retryPolicy: {
        retryClass: resolved.package.implementation.retryClass,
        maxAttempts: resolved.package.implementation.maxAttempts
      },
      idempotencyKey: input.idempotencyKey,
      requestHash,
      completionPolicy: input.completionPolicy,
      createdAt: now
    };
    const action: ActionIntent = {
      ...actionBase,
      actionHash: sha256(actionBase),
      status: isRead ? "permitted" : "pending_approval"
    };

    if (isRead) return this.executePermittedRead(task, contract, action, resolved, connection);
    return this.createWriteApproval(task, contract, action, resolved, connection, adapter);
  }

  getActionOutcome(taskId: string, actionIntentId: string): RuntimeActionOutcome {
    const task = this.convergeExpiredApprovalState(taskId);
    const action = this.requireEntity<ActionIntent>(ENTITY.actionIntent, actionIntentId, "ActionIntentNotFound").data;
    if (action.taskId !== task.id) {
      throw new RuntimeError(404, "ActionIntentNotFound", `Action ${actionIntentId} was not found for this task`);
    }
    this.assertActionIntentIntegrity(action);
    const permits = this.db
      .list<ExecutionPermit>(ENTITY.permit)
      .map((entity) => entity.data)
      .filter(
        (permit) =>
          permit.taskId === task.id &&
          (permit.kind === "action" || permit.kind === "read") &&
          permit.actionIntentId === action.id
      );
    const permitIds = new Set(permits.map((permit) => permit.id));
    const actionInvocations = this.db
      .list<Invocation>(ENTITY.invocation)
      .map((entity) => entity.data)
      .filter((invocation) => invocation.taskId === task.id && permitIds.has(invocation.permitId));
    const invocationIds = new Set(actionInvocations.map((invocation) => invocation.id));
    const verificationRuns = this.db
      .list<VerificationRun>(ENTITY.verificationRun)
      .map((entity) => entity.data)
      .filter((run) => run.taskId === task.id && invocationIds.has(run.parentInvocationId));
    const readbackIds = new Set(verificationRuns.map((run) => run.readbackInvocationId));
    const readbackInvocations = this.db
      .list<Invocation>(ENTITY.invocation)
      .map((entity) => entity.data)
      .filter((invocation) => invocation.taskId === task.id && readbackIds.has(invocation.id));
    const invocations = [...actionInvocations, ...readbackInvocations];
    const evidenceIds = new Set(verificationRuns.flatMap((run) => run.evidenceIds));
    const evidence = this.db
      .list<RuntimeEvidence>(ENTITY.evidence)
      .map((entity) => entity.data)
      .filter((item) => item.taskId === task.id && evidenceIds.has(item.id));
    const approval = this.approvalForAction(action.id);
    return { task, action, ...(approval ? { approval } : {}), invocations, verificationRuns, evidence };
  }

  completeTaskWithReceipt(
    taskId: string,
    input: CompleteTaskWithReceiptInput
  ): { task: Task; receipt: Receipt } {
    const initial = this.convergeExpiredApprovalState(taskId);
    if (initial.controllerStatus === "stopped") {
      if (!initial.receiptId) throw new RuntimeError(409, "TaskStopped", "Stopped task has no receipt");
      const receipt = this.requireEntity<Receipt>(ENTITY.receipt, initial.receiptId, "ReceiptNotFound").data;
      return { task: initial, receipt };
    }
    if (!this.nonEmptyString(input.summary) || input.summary.trim().length > 500) {
      throw new RuntimeError(400, "CompletionSummaryInvalid", "Completion summary must contain 1 to 500 characters");
    }
    for (const [name, hash] of Object.entries(input.artifactHashes ?? {})) {
      if (
        ["contract", "actions", "releaseBundle", "workflowPackage"].includes(name) ||
        !/^[A-Za-z][A-Za-z0-9_.-]{0,79}$/.test(name) ||
        !/^sha256:[a-f0-9]{64}$/.test(hash)
      ) {
        throw new RuntimeError(400, "CompletionArtifactHashInvalid", "Completion artifact hashes are invalid");
      }
    }
    const actionIds = [...new Set(input.actionIntentIds)];
    if (actionIds.length === 0) {
      throw new RuntimeError(409, "CompletionEvidenceRequired", "Completion requires at least one verified action");
    }
    const invocationIds: string[] = [];
    const evidenceById = new Map<string, RuntimeEvidence>();
    for (const actionId of actionIds) {
      const outcome = this.getActionOutcome(taskId, actionId);
      if (outcome.action.status !== "succeeded") {
        throw new RuntimeError(409, "CompletionActionUnverified", `Action ${actionId} is ${outcome.action.status}`);
      }
      const verifiedRuns = outcome.verificationRuns.filter((run) => run.status === "verified");
      const strongEvidence = outcome.evidence.filter(
        (item) => item.strength === "strong" && verifiedRuns.some((run) => run.evidenceIds.includes(item.id))
      );
      if (strongEvidence.length === 0) {
        throw new RuntimeError(409, "CompletionEvidenceRequired", `Action ${actionId} has no strong verifier evidence`);
      }
      for (const invocation of outcome.invocations) invocationIds.push(invocation.id);
      for (const run of verifiedRuns) invocationIds.push(run.readbackInvocationId);
      for (const item of strongEvidence) evidenceById.set(item.id, item);
    }
    const task = this.withTaskUpdate(initial, {
      controllerStatus: "stopped",
      outcomeStatus: "verified",
      stopReason: "completion_checked",
      currentNodeId: undefined
    });
    const receipt = this.buildReceipt(
      task,
      input.summary.trim(),
      actionIds,
      [...new Set(invocationIds)],
      [...evidenceById.values()],
      input.artifactHashes
    );
    const completed = { ...task, receiptId: receipt.id, updatedAt: this.nowIso() };
    this.db.transaction(() => {
      this.db.put(ENTITY.receipt, receipt.id, receipt, { status: receipt.outcomeStatus });
      this.db.put(ENTITY.task, completed.id, completed, { status: completed.controllerStatus });
    });
    this.emit(taskId, "receipt.created", { receiptId: receipt.id, outcomeStatus: receipt.outcomeStatus });
    this.emit(taskId, "task.completed", { outcomeStatus: completed.outcomeStatus });
    return { task: completed, receipt };
  }

  listTasks(): Task[] {
    return this.db
      .list<Task>(ENTITY.task)
      .map((entity) => this.convergeExpiredApprovalState(entity.id));
  }

  getTask(taskId: string): TaskDetails {
    const task = this.convergeExpiredApprovalState(taskId);
    const contract = this.requireRuntimeContract(task);
    const approvals = task.approvalIds
      .map((id) => this.db.get<ApprovalRequest>(ENTITY.approval, id)?.data)
      .filter((approval): approval is ApprovalRequest => Boolean(approval));
    return { task, contract, approvals };
  }

  startTask(taskId: string): TaskDetails {
    let task = this.requireTask(taskId);
    if (task.controllerStatus === "waiting_for_approval") return this.getTask(taskId);
    if (task.controllerStatus === "stopped") {
      throw new RuntimeError(409, "TaskStopped", "A stopped task cannot be started again");
    }
    if (task.controllerStatus !== "ready" && task.controllerStatus !== "running") {
      throw new RuntimeError(409, "TaskNotStartable", `Task is ${task.controllerStatus}`);
    }

    if (task.controllerStatus === "ready") {
      task = this.updateTask(task, { controllerStatus: "running" });
      this.emit(task.id, "task.started", { contractId: task.contractId, revision: task.contractRevision });
    }
    try {
      this.preflightWorkflowCapabilities(task);
      this.advanceUntilWait(task);
    } catch (error) {
      const latest = this.requireTask(taskId);
      if (latest.controllerStatus !== "stopped" || !latest.receiptId) {
        const stopped = latest.controllerStatus === "stopped"
          ? latest
          : this.withTaskUpdate(latest, {
              controllerStatus: "stopped",
              outcomeStatus: "failed",
              stopReason: this.errorCode(error)
            });
        const actionIds = this.db
          .list<ActionIntent>(ENTITY.actionIntent)
          .map((entity) => entity.data)
          .filter((action) => action.taskId === taskId)
          .map((action) => action.id);
        const invocationIds = this.db
          .list<Invocation>(ENTITY.invocation)
          .map((entity) => entity.data)
          .filter((invocation) => invocation.taskId === taskId)
          .map((invocation) => invocation.id);
        this.createTerminalReceipt(
          stopped,
          `Workflow failed closed: ${this.errorMessage(error)}`,
          actionIds,
          invocationIds
        );
        this.emit(taskId, "task.stopped", { outcomeStatus: "failed", stopReason: stopped.stopReason });
      }
      throw error;
    }
    return this.getTask(taskId);
  }

  private preflightWorkflowCapabilities(task: Task): void {
    const contract = this.requireWorkflowContract(task);
    for (const lock of contract.capabilityLock) {
      const capability = this.resolveLockedCapability(lock.semanticId, contract.capabilityLock);
      this.providerAdapters.resolve(capability);
      this.planConnection(capability, task, {});
    }
  }

  issueApprovalPresenceChallenge(
    taskId: string,
    approvalId: string
  ): { userPresenceToken: string; expiresAt: string } {
    const task = this.convergeExpiredApprovalState(taskId);
    const approval = this.db.get<ApprovalRequest>(ENTITY.approval, approvalId)?.data;
    if (!approval || approval.taskId !== task.id) {
      throw new RuntimeError(404, "ApprovalNotFound", `Approval ${approvalId} was not found for this task`);
    }
    if (approval.status !== "pending" || task.controllerStatus !== "waiting_for_approval") {
      throw new RuntimeError(409, "ApprovalNotPending", "A user-presence challenge requires a pending approval");
    }

    const createdAt = this.nowIso();
    const expiresAt = new Date(this.now().getTime() + 60_000).toISOString();
    const challengeBase = {
      id: createId("presence"),
      taskId,
      approvalId,
      snapshotId: approval.snapshotId,
      snapshotHash: approval.snapshotHash,
      previewHash: approval.previewHash,
      expiresAt,
      createdAt
    };
    const userPresenceToken = `${challengeBase.id}.${signHmac(challengeBase, this.permitSecret)}`;
    const challenge: ApprovalPresenceChallenge = {
      ...challengeBase,
      tokenHash: sha256(userPresenceToken),
      status: "issued"
    };

    this.db.transaction(() => {
      for (const existing of this.db
        .list<ApprovalPresenceChallenge>(ENTITY.presenceChallenge, { status: "issued" })
        .map((item) => item.data)
        .filter((item) => item.taskId === taskId && item.approvalId === approvalId)) {
        this.db.put(
          ENTITY.presenceChallenge,
          existing.id,
          { ...existing, status: "invalidated" },
          { status: "invalidated" }
        );
      }
      this.db.put(ENTITY.presenceChallenge, challenge.id, challenge, { status: challenge.status });
    });
    this.emit(taskId, "approval.user_presence_confirmed", {
      approvalId,
      challengeId: challenge.id,
      expiresAt
    });
    return { userPresenceToken, expiresAt };
  }

  decideApproval(taskId: string, approvalId: string, decision: ApprovalDecisionInput): TaskDetails {
    const task = this.requireTask(taskId);
    const approvalEntity = this.db.get<ApprovalRequest>(ENTITY.approval, approvalId);
    if (!approvalEntity || approvalEntity.data.taskId !== taskId) {
      throw new RuntimeError(404, "ApprovalNotFound", `Approval ${approvalId} was not found for this task`);
    }
    const approval = approvalEntity.data;
    if (approval.status !== "pending") {
      throw new RuntimeError(409, "ApprovalAlreadyDecided", `Approval is already ${approval.status}`);
    }
    if (Date.parse(approval.expiresAt) <= this.now().getTime()) {
      this.convergeExpiredApprovalState(taskId);
      throw new RuntimeError(409, "ApprovalExpired", "Approval request has expired");
    }

    const snapshot = this.requireSnapshot<ResolvedActionSnapshot>(approval.snapshotId, "action");
    this.assertApprovalBindings(approval, snapshot, decision);
    this.assertActiveContract(task, snapshot.contractId, snapshot.contractRevision, snapshot.contractHash);
    const presenceChallenge = this.requirePresenceChallenge(
      task,
      approval,
      snapshot,
      decision.userPresenceToken
    );
    const actionEntity = this.requireEntity<ActionIntent>(
      ENTITY.actionIntent,
      snapshot.actionIntentId,
      "ActionIntentNotFound"
    );
    this.assertActionIntentIntegrity(actionEntity.data);

    const decidedAt = this.nowIso();
    if (decision.decision === "reject") {
      const rejected: ApprovalRequest = { ...approval, status: "rejected", decidedAt };
      const rejectedAction: ActionIntent = { ...actionEntity.data, status: "rejected" };
      if (actionEntity.data.completionPolicy === "return_control") {
        const returned = this.withTaskUpdate(task, {
          controllerStatus: "ready",
          outcomeStatus: "pending",
          currentNodeId: undefined
        });
        this.db.transaction(() => {
          this.db.put(ENTITY.approval, rejected.id, rejected, { status: rejected.status });
          this.db.put(
            ENTITY.resolvedSnapshot,
            snapshot.id,
            { ...snapshot, status: "invalidated" },
            { status: "invalidated" }
          );
          this.db.put(ENTITY.actionIntent, rejectedAction.id, rejectedAction, { status: rejectedAction.status });
          this.db.put(
            ENTITY.presenceChallenge,
            presenceChallenge.id,
            { ...presenceChallenge, status: "consumed" },
            { status: "consumed" }
          );
          this.db.put(ENTITY.task, returned.id, returned, { status: returned.controllerStatus });
        });
        this.emit(taskId, "approval.rejected", { approvalId, actionIntentId: rejectedAction.id });
        this.emit(taskId, "action.completed", {
          actionIntentId: rejectedAction.id,
          status: "rejected",
          reason: "approval_rejected"
        });
        this.emit(taskId, "control.returned", { actionIntentId: rejectedAction.id });
        return this.getTask(taskId);
      }
      const stopped = this.withTaskUpdate(task, {
        controllerStatus: "stopped",
        outcomeStatus: "cancelled",
        stopReason: "approval_rejected",
        currentNodeId: task.currentNodeId
      });
      this.db.transaction(() => {
        this.db.put(ENTITY.approval, rejected.id, rejected, { status: rejected.status });
        this.db.put(
          ENTITY.resolvedSnapshot,
          snapshot.id,
          { ...snapshot, status: "invalidated" },
          { status: "invalidated" }
        );
        this.db.put(
          ENTITY.presenceChallenge,
          presenceChallenge.id,
          { ...presenceChallenge, status: "consumed" },
          { status: "consumed" }
        );
        this.db.put(ENTITY.actionIntent, rejectedAction.id, rejectedAction, { status: rejectedAction.status });
        this.db.put(ENTITY.task, stopped.id, stopped, { status: stopped.controllerStatus });
      });
      this.emit(taskId, "approval.rejected", { approvalId });
      this.createTerminalReceipt(stopped, "The requested calendar effect was rejected", [], []);
      return this.getTask(taskId);
    }

    const release = this.requireEntity<CapabilityRelease>("capability_release", snapshot.releaseId, "ReleaseNotFound");
    if (release.data.status !== "active") {
      throw new RuntimeError(409, "CapabilityReleaseUnavailable", "The approved capability release is no longer active");
    }
    this.assertVerificationPathAvailable(task, snapshot);

    const approved: ApprovalRequest = { ...approval, status: "approved", decidedAt };
    const permit = this.createActionPermit(task, snapshot, approved.id);
    const permittedAction: ActionIntent = { ...actionEntity.data, status: "permitted" };
    const running = this.withTaskUpdate(task, { controllerStatus: "running" });

    this.db.transaction(() => {
      this.db.put(ENTITY.approval, approved.id, approved, { status: approved.status });
      this.db.put(ENTITY.resolvedSnapshot, snapshot.id, { ...snapshot, status: "used" }, { status: "used" });
      this.db.put(ENTITY.actionIntent, permittedAction.id, permittedAction, { status: permittedAction.status });
      this.db.put(ENTITY.permit, permit.id, permit, { status: permit.status });
      this.db.put(
        ENTITY.presenceChallenge,
        presenceChallenge.id,
        { ...presenceChallenge, status: "consumed" },
        { status: "consumed" }
      );
      this.db.put(ENTITY.task, running.id, running, { status: running.controllerStatus });
    });
    this.emit(taskId, "approval.approved", { approvalId, snapshotId: snapshot.id });
    this.emit(taskId, "permit.issued", { permitId: permit.id, kind: permit.kind });

    this.executePermit(permit.id);
    return this.getTask(taskId);
  }

  executePermit(permitId: string): Task {
    const permitEntity = this.db.get<ExecutionPermit>(ENTITY.permit, permitId);
    if (!permitEntity) throw new RuntimeError(404, "PermitNotFound", `Permit ${permitId} was not found`);
    if (permitEntity.data.kind !== "action") {
      throw new RuntimeError(400, "PermitKindMismatch", "Only action permits can be invoked through executePermit");
    }
    const permit = permitEntity.data;
    try {
      const result = this.invokeRaw(permit);
      return this.verifyAndFinalize(permit, result);
    } catch (error) {
      if (error instanceof RuntimeError && this.isPermitControlError(error.code)) throw error;
      if (error instanceof UnknownProviderOutcomeError) {
        return this.recordUnknownOutcome(permit, error);
      }
      return this.recordFailedInvocation(permit, error);
    }
  }

  listEvents(taskId: string, afterSequence = 0): TaskEvent[] {
    this.convergeExpiredApprovalState(taskId);
    return this.db.listEvents(taskId, afterSequence).map((event) => this.toTaskEvent(taskId, event));
  }

  listReceipts(taskId: string): Receipt[] {
    this.convergeExpiredApprovalState(taskId);
    return this.db
      .list<Receipt>(ENTITY.receipt)
      .map((entity) => entity.data)
      .filter((receipt) => receipt.taskId === taskId);
  }

  listApprovals(taskId: string): ApprovalRequest[] {
    return this.getTask(taskId).approvals;
  }

  cancelTask(taskId: string): TaskDetails {
    const task = this.convergeExpiredApprovalState(taskId);
    if (task.controllerStatus === "stopped") return this.getTask(taskId);

    const approvals = task.approvalIds
      .map((id) => this.db.get<ApprovalRequest>(ENTITY.approval, id)?.data)
      .filter((approval): approval is ApprovalRequest => Boolean(approval));
    const pendingApprovals = approvals.filter((approval) => approval.status === "pending");
    const issuedPermits = this.db
      .list<ExecutionPermit>(ENTITY.permit)
      .map((entity) => entity.data)
      .filter((permit) => permit.taskId === taskId && permit.status === "issued");
    const issuedPresenceChallenges = this.db
      .list<ApprovalPresenceChallenge>(ENTITY.presenceChallenge, { status: "issued" })
      .map((entity) => entity.data)
      .filter((challenge) => challenge.taskId === taskId);
    const stopped = this.withTaskUpdate(task, {
      controllerStatus: "stopped",
      outcomeStatus: "cancelled",
      stopReason: "user_cancelled"
    });

    this.db.transaction(() => {
      for (const approval of pendingApprovals) {
        this.db.put(
          ENTITY.approval,
          approval.id,
          { ...approval, status: "invalidated", decidedAt: this.nowIso() },
          { status: "invalidated" }
        );
        const snapshot = this.db.get<ResolvedInvocationSnapshot>(ENTITY.resolvedSnapshot, approval.snapshotId)?.data;
        if (snapshot) {
          this.db.put(
            ENTITY.resolvedSnapshot,
            snapshot.id,
            { ...snapshot, status: "invalidated" },
            { status: "invalidated" }
          );
        }
      }
      for (const permit of issuedPermits) {
        this.db.put(ENTITY.permit, permit.id, { ...permit, status: "revoked" }, { status: "revoked" });
      }
      for (const challenge of issuedPresenceChallenges) {
        this.db.put(
          ENTITY.presenceChallenge,
          challenge.id,
          { ...challenge, status: "invalidated" },
          { status: "invalidated" }
        );
      }
      this.db.put(ENTITY.task, stopped.id, stopped, { status: stopped.controllerStatus });
    });
    this.emit(taskId, "task.cancelled", {
      invalidatedApprovalIds: pendingApprovals.map((approval) => approval.id),
      revokedPermitIds: issuedPermits.map((permit) => permit.id),
      invalidatedPresenceChallengeIds: issuedPresenceChallenges.map((challenge) => challenge.id)
    });
    this.createTerminalReceipt(stopped, "Task cancelled by the user", [], []);
    return this.getTask(taskId);
  }

  private convergeExpiredApprovalState(taskId: string): Task {
    const initial = this.requireTask(taskId);
    if (initial.controllerStatus === "stopped") return initial;

    const expiredInitially = initial.approvalIds.some((approvalId) => {
      const approval = this.db.get<ApprovalRequest>(ENTITY.approval, approvalId)?.data;
      return approval?.status === "pending" && Date.parse(approval.expiresAt) <= this.now().getTime();
    });
    if (!expiredInitially) return initial;

    let convergence:
      | {
          task: Task;
          receipt?: Receipt;
          approvalIds: string[];
          snapshotIds: string[];
          presenceChallengeIds: string[];
          actionIds: string[];
          returnedControl: boolean;
        }
      | undefined;

    this.db.transaction(() => {
      const current = this.requireTask(taskId);
      if (current.controllerStatus === "stopped") return;
      const expiredApprovals = current.approvalIds
        .map((approvalId) => this.db.get<ApprovalRequest>(ENTITY.approval, approvalId)?.data)
        .filter(
          (approval): approval is ApprovalRequest =>
            Boolean(approval) &&
            approval?.status === "pending" &&
            Date.parse(approval.expiresAt) <= this.now().getTime()
        );
      if (expiredApprovals.length === 0) return;

      const expiredIds = new Set(expiredApprovals.map((approval) => approval.id));
      const snapshots = expiredApprovals
        .map((approval) => this.db.get<ResolvedInvocationSnapshot>(ENTITY.resolvedSnapshot, approval.snapshotId)?.data)
        .filter((snapshot): snapshot is ResolvedInvocationSnapshot => Boolean(snapshot));
      const actions = snapshots
        .filter((snapshot): snapshot is ResolvedActionSnapshot => snapshot.kind === "action")
        .map((snapshot) => this.db.get<ActionIntent>(ENTITY.actionIntent, snapshot.actionIntentId)?.data)
        .filter((action): action is ActionIntent => Boolean(action));
      const presenceChallenges = this.db
        .list<ApprovalPresenceChallenge>(ENTITY.presenceChallenge, { status: "issued" })
        .map((item) => item.data)
        .filter((challenge) => challenge.taskId === taskId && expiredIds.has(challenge.approvalId));
      const returnedControl =
        actions.length === snapshots.length &&
        actions.length > 0 &&
        actions.every((action) => action.completionPolicy === "return_control");
      const nextTask = returnedControl
        ? this.withTaskUpdate(current, {
            controllerStatus: "ready",
            outcomeStatus: "pending",
            currentNodeId: undefined
          })
        : this.withTaskUpdate(current, {
            controllerStatus: "stopped",
            outcomeStatus: "cancelled",
            stopReason: "approval_expired"
          });
      const receipt = returnedControl
        ? undefined
        : this.buildReceipt(
            nextTask,
            "Approval expired before the external effect was authorized",
            [],
            [],
            []
          );
      const persistedTask: Task = receipt
        ? { ...nextTask, receiptId: receipt.id, updatedAt: this.nowIso() }
        : nextTask;

      for (const approval of expiredApprovals) {
        this.db.put(
          ENTITY.approval,
          approval.id,
          { ...approval, status: "invalidated", decidedAt: this.nowIso() },
          { status: "invalidated" }
        );
      }
      for (const snapshot of snapshots) {
        this.db.put(
          ENTITY.resolvedSnapshot,
          snapshot.id,
          { ...snapshot, status: "invalidated" },
          { status: "invalidated" }
        );
      }
      for (const action of actions) {
        this.db.put(
          ENTITY.actionIntent,
          action.id,
          { ...action, status: "rejected" },
          { status: "rejected" }
        );
      }
      for (const challenge of presenceChallenges) {
        this.db.put(
          ENTITY.presenceChallenge,
          challenge.id,
          { ...challenge, status: "invalidated" },
          { status: "invalidated" }
        );
      }
      if (receipt) this.db.put(ENTITY.receipt, receipt.id, receipt, { status: receipt.outcomeStatus });
      this.db.put(ENTITY.task, persistedTask.id, persistedTask, { status: persistedTask.controllerStatus });
      convergence = {
        task: persistedTask,
        ...(receipt ? { receipt } : {}),
        approvalIds: expiredApprovals.map((approval) => approval.id),
        snapshotIds: snapshots.map((snapshot) => snapshot.id),
        presenceChallengeIds: presenceChallenges.map((challenge) => challenge.id),
        actionIds: actions.map((action) => action.id),
        returnedControl
      };
    });

    if (!convergence) return this.requireTask(taskId);
    this.emit(taskId, "approval.expired", {
      approvalIds: convergence.approvalIds,
      snapshotIds: convergence.snapshotIds,
      invalidatedPresenceChallengeIds: convergence.presenceChallengeIds
    });
    for (const actionId of convergence.actionIds) {
      this.emit(taskId, "action.completed", {
        actionIntentId: actionId,
        status: "rejected",
        reason: "approval_expired"
      });
    }
    if (convergence.returnedControl) {
      this.emit(taskId, "control.returned", { reason: "approval_expired" });
    } else if (convergence.receipt) {
      this.emit(taskId, "receipt.created", {
        receiptId: convergence.receipt.id,
        outcomeStatus: convergence.receipt.outcomeStatus
      });
      this.emit(taskId, "task.stopped", {
        outcomeStatus: convergence.task.outcomeStatus,
        stopReason: convergence.task.stopReason
      });
    }
    return convergence.task;
  }

  private advanceUntilWait(initialTask: Task): void {
    let task = initialTask;
    const contract = this.requireWorkflowContract(task);
    const workflow = this.requireEntity<WorkflowPackage>(
      "workflow_package",
      contract.workflowPackageId,
      "WorkflowNotFound"
    ).data;
    let progressed = true;

    while (progressed && task.controllerStatus === "running") {
      progressed = false;
      for (const node of workflow.nodes) {
        const status = this.nodeStatus(task, node.id);
        if (status === "succeeded" || status === "verified" || status === "skipped") continue;
        if (!node.dependsOn.every((dependency) => this.isNodeComplete(task, dependency))) continue;

        progressed = true;
        if (
          this.isDirectCalendarInput(task.input)
          && ["read-weather", "find-places", "build-route-query", "estimate-route"].includes(node.id)
        ) {
          task = this.setNodeResult(task, node, "skipped", { reason: "explicit_calendar_input" });
          this.emit(task.id, "node.skipped", { nodeId: node.id, reason: "explicit_calendar_input" });
          continue;
        }
        if (
          ["select-top-repository", "get-top-repository"].includes(node.id)
          && !this.hasGithubSearchResults(task)
        ) {
          task = this.setNodeResult(task, node, "skipped", { reason: "no_search_results" });
          this.emit(task.id, "node.skipped", { nodeId: node.id, reason: "no_search_results" });
          continue;
        }
        if (node.kind === "transform") {
          task = this.runTransformNode(task, node);
          continue;
        }
        if (node.kind === "capability") {
          if (!node.capabilityRef) {
            throw new RuntimeError(409, "WorkflowInvalid", `Capability node ${node.id} has no capabilityRef`);
          }
          const canonicalInput = this.resolveNodeInput(task, node);
          const submission = this.submitAction({
            taskId: task.id,
            source: { kind: "workflow_node", nodeId: node.id },
            capabilityRef: node.capabilityRef,
            canonicalInput,
            rationaleSummary: node.name,
            idempotencyKey: sha256({ taskId: task.id, nodeId: node.id }),
            completionPolicy: "stop_task"
          });
          if (submission.kind === "approval_required") return;
          task = this.setNodeResult(
            submission.task,
            node,
            "succeeded",
            submission.output,
            submission.action.id,
            submission.invocation.id
          );
          this.emit(task.id, "node.succeeded", {
            nodeId: node.id,
            actionIntentId: submission.action.id,
            invocationId: submission.invocation.id
          });
          continue;
        }
        if (node.kind === "user_input") {
          task = this.completePassiveNode(task, node, task.input);
          continue;
        }
        if (node.kind === "verification") break;
        if (node.kind === "result") {
          const outputs = this.nodeOutputs(task);
          const output = node.dependsOn.length === 1 ? outputs[node.dependsOn[0]!] : outputs;
          task = this.completePassiveNode(task, node, output);
        }
      }
    }

    if (task.controllerStatus === "running") {
      const incomplete = workflow.nodes.filter((node) => !this.isNodeComplete(task, node.id));
      if (incomplete.length === 0) {
        this.completeReadOnlyWorkflow(task);
      } else if (!incomplete.some((node) => node.kind === "verification")) {
        throw new RuntimeError(409, "WorkflowBlocked", "Workflow contains unresolved dependencies");
      }
    }
  }

  private runTransformNode(task: Task, node: WorkflowNode): Task {
    this.emit(task.id, "node.started", { nodeId: node.id, kind: node.kind });
    const operation = node.config?.operation;
    let output: unknown;
    if (operation === "build_calendar_event") output = this.buildCalendarEvent(task.input);
    else if (operation === "build_trip_route_query") output = this.buildTripRouteQuery(task.input);
    else if (operation === "compose_trip_calendar_event") output = this.composeTripCalendarEvent(task);
    else if (operation === "build_github_query") output = this.buildGithubQuery(task.input);
    else if (operation === "select_top_github_repository") output = this.selectTopGithubRepository(task);
    else if (operation === "analyze_github_repositories") output = this.analyzeGithubRepositories(task);
    else output = { ...task.input };
    const updated = this.setNodeResult(task, node, "succeeded", output);
    this.emit(task.id, "node.succeeded", { nodeId: node.id, output });
    return updated;
  }

  private completeReadOnlyWorkflow(task: Task): void {
    const contract = this.requireWorkflowContract(task);
    const workflow = this.requireEntity<WorkflowPackage>(
      "workflow_package",
      contract.workflowPackageId,
      "WorkflowNotFound"
    ).data;
    this.assertWorkflowPackageIntegrity(workflow);
    if (workflow.packageHash !== contract.workflowPackageHash) {
      throw new RuntimeError(409, "WorkflowPackageHashMismatch", "Workflow package no longer matches the execution contract");
    }
    const actions = this.db
      .list<ActionIntent>(ENTITY.actionIntent)
      .map((entity) => entity.data)
      .filter((action) => action.taskId === task.id);
    const invocations = this.db
      .list<Invocation>(ENTITY.invocation)
      .map((entity) => entity.data)
      .filter((invocation) => invocation.taskId === task.id);
    const nodeRuns = this.db
      .list<WorkflowNodeRun>(ENTITY.nodeRun)
      .map((entity) => entity.data)
      .filter((run) => run.taskId === task.id);
    const assertionResults: VerificationRun["assertionResults"] = [];

    for (const node of workflow.nodes.filter((candidate) => candidate.kind === "capability")) {
      const run = nodeRuns.find((candidate) => candidate.nodeId === node.id);
      if (run?.status === "skipped") {
        assertionResults.push({
          assertion: `capability_output:${node.id}`,
          passed: true,
          detail: `Optional read ${node.id} was explicitly skipped`
        });
        continue;
      }
      const action = actions.find(
        (candidate) => candidate.source.kind === "workflow_node" && candidate.source.nodeId === node.id
      );
      const invocation = run?.invocationId
        ? invocations.find((candidate) => candidate.id === run.invocationId)
        : undefined;
      let issues: string[] = [];
      if (!action || action.status !== "succeeded") issues.push(`action for ${node.id} did not succeed`);
      if (!invocation || invocation.status !== "succeeded") issues.push(`invocation for ${node.id} did not succeed`);
      if (invocation?.status === "succeeded") {
        const capability = this.resolveLockedCapabilityRef(
          node.capabilityRef ?? invocation.capabilityRef,
          contract.capabilityLock,
          true
        );
        issues = [
          ...issues,
          ...this.jsonSchemaIssues(capability.definition.outputSchema, invocation.output, `capabilities.${node.id}.output`)
        ];
      }
      assertionResults.push({
        assertion: `capability_output:${node.id}`,
        passed: issues.length === 0,
        detail: issues.length ? issues.join("; ") : `Output from ${node.id} satisfies its locked capability schema`
      });
    }

    const outputs = this.nodeOutputs(task);
    const result = outputs["result"];
    const resultIssues = this.jsonSchemaIssues(contract.outputSchema, result, "result");
    assertionResults.push({
      assertion: "workflow_output_schema",
      passed: resultIssues.length === 0,
      detail: resultIssues.length ? resultIssues.join("; ") : "Final result satisfies the Workflow output schema"
    });
    for (const assertion of contract.successAssertions) {
      assertionResults.push(this.evaluateReadOnlySuccessAssertion(assertion, actions, invocations, result));
    }

    const successfulInvocations = invocations.filter((invocation) => invocation.status === "succeeded");
    const allPassed =
      successfulInvocations.length > 0
      && assertionResults.length > 0
      && assertionResults.every((assertion) => assertion.passed);
    const verificationRunId = createId("verify_run");
    const verificationRun: VerificationRun = {
      id: verificationRunId,
      taskId: task.id,
      scope: "task",
      verificationIntentId: `${contract.id}:read-only-completion`,
      parentInvocationId: successfulInvocations[0]?.id ?? "",
      readbackInvocationId: successfulInvocations.at(-1)?.id ?? "",
      status: allPassed ? "verified" : "failed",
      assertionResults,
      evidenceIds: [],
      createdAt: this.nowIso()
    };
    if (!allPassed) {
      this.db.put(ENTITY.verificationRun, verificationRun.id, verificationRun, { status: verificationRun.status });
      this.emit(task.id, "verification.completed", {
        verificationRunId: verificationRun.id,
        scope: "task",
        status: "failed",
        assertionResults
      });
      throw new RuntimeError(
        409,
        "ReadOnlyWorkflowVerificationFailed",
        "Read-only Workflow result did not satisfy its locked completion contract",
        { assertionResults }
      );
    }

    const evidence: RuntimeEvidence = {
      id: createId("evidence"),
      taskId: task.id,
      verificationRunId,
      label: "Permit-bound read results and deterministic analysis",
      value: result,
      strength: "strong",
      createdAt: this.nowIso()
    };
    verificationRun.evidenceIds = [evidence.id];
    const completed = this.withTaskUpdate(task, {
      controllerStatus: "stopped",
      outcomeStatus: "verified",
      stopReason: "read_only_workflow_completed",
      currentNodeId: undefined
    });
    this.db.transaction(() => {
      this.db.put(ENTITY.verificationRun, verificationRun.id, verificationRun, { status: verificationRun.status });
      this.db.put(ENTITY.evidence, evidence.id, evidence, { status: "verified" });
    });
    this.emit(task.id, "verification.completed", {
      verificationRunId: verificationRun.id,
      scope: "task",
      status: "verified",
      evidenceId: evidence.id
    });
    this.createTerminalReceipt(
      completed,
      actions.some((action) => action.capabilityRef.startsWith("github."))
        ? "GitHub repository discovery completed from bounded public reads"
        : "Read-only workflow completed from permit-bound provider results",
      actions.filter((action) => action.status === "succeeded").map((action) => action.id),
      successfulInvocations.map((invocation) => invocation.id),
      [evidence]
    );
    this.emit(task.id, "task.completed", { outcomeStatus: "verified", mode: "read_only" });
  }

  private evaluateReadOnlySuccessAssertion(
    assertion: string,
    actions: ActionIntent[],
    invocations: Invocation[],
    result: unknown
  ): VerificationRun["assertionResults"][number] {
    if (assertion === "repository_search_completed") {
      const searchAction = actions.find(
        (action) => this.semanticId(action.capabilityRef) === "github.search_repositories"
      );
      const permitIds = new Set(
        this.db
          .list<ReadExecutionPermit>(ENTITY.permit)
          .map((entity) => entity.data)
          .filter(
            (permit) => permit.kind === "read" && permit.actionIntentId === searchAction?.id
          )
          .map((permit) => permit.id)
      );
      const searchInvocation = invocations.find(
        (invocation) => permitIds.has(invocation.permitId) && invocation.status === "succeeded"
      );
      const passed = searchAction?.status === "succeeded" && Boolean(searchInvocation);
      return {
        assertion,
        passed,
        detail: passed
          ? "The contract-bound GitHub repository search completed successfully"
          : "No successful invocation is bound to the GitHub repository search action"
      };
    }

    if (assertion === "analysis_is_bound_to_read_results") {
      const searchInvocation = invocations.find(
        (invocation) =>
          invocation.status === "succeeded"
          && this.semanticId(invocation.capabilityRef) === "github.search_repositories"
      );
      const search = this.asRecord(searchInvocation?.output);
      const readItems = Array.isArray(search.items) ? search.items.map((item) => this.asRecord(item)) : undefined;
      const resultRecord = this.asRecord(result);
      const repositories = Array.isArray(resultRecord.repositories)
        ? resultRecord.repositories.map((item) => this.asRecord(item))
        : undefined;
      const readNames = readItems?.map((item) => item.full_name);
      const resultNames = repositories?.map((item) => item.fullName);
      const namesAreStrings =
        readNames?.every((name) => this.nonEmptyString(name)) === true
        && resultNames?.every((name) => this.nonEmptyString(name)) === true;
      const sortedReadNames = namesAreStrings ? [...(readNames as string[])].sort() : [];
      const sortedResultNames = namesAreStrings ? [...(resultNames as string[])].sort() : [];
      const sameRepositories =
        namesAreStrings
        && sortedReadNames.length === sortedResultNames.length
        && sortedReadNames.every((name, index) => name === sortedResultNames[index]);
      const queryIsBound =
        searchInvocation !== undefined
        && this.nonEmptyString(searchInvocation.canonicalInput.q)
        && resultRecord.query === searchInvocation.canonicalInput.q;
      const passed = Boolean(readItems && repositories && sameRepositories && queryIsBound);
      return {
        assertion,
        passed,
        detail: passed
          ? `The deterministic analysis is bound to all ${repositories?.length ?? 0} searched repositories`
          : "The final analysis contains repositories or a query not present in the bounded search output"
      };
    }

    return {
      assertion,
      passed: false,
      detail: `No trusted runtime evaluator is registered for ${assertion}`
    };
  }

  private completePassiveNode(task: Task, node: WorkflowNode, output: unknown): Task {
    const updated = this.setNodeResult(task, node, "succeeded", output);
    this.emit(task.id, "node.succeeded", { nodeId: node.id });
    return updated;
  }

  private executePermittedRead(
    task: Task,
    contract: RuntimeExecutionContract,
    action: ActionIntent,
    resolved: CapabilityExecutionBinding,
    connection: ConnectionBinding
  ): RuntimeActionSubmission {
    const expiresAt = new Date(this.now().getTime() + 5 * 60_000).toISOString();
    const snapshotBase = {
      kind: "read" as const,
      id: createId("snapshot"),
      taskId: task.id,
      actionIntentId: action.id,
      actionHash: action.actionHash,
      contractId: contract.id,
      contractRevision: contract.revision,
      contractHash: contract.contractHash,
      canonicalInputHash: sha256(action.canonicalInput),
      capabilityDefinitionId: resolved.definition.id,
      capabilityDefinitionVersion: resolved.definition.version,
      releaseId: resolved.release.id,
      packageDigest: resolved.package.packageDigest,
      implementationId: resolved.package.implementation.id,
      implementationVersion: resolved.package.version,
      provider: resolved.package.provider,
      connectionRef: connection.connectionRef,
      targetAccountRef: connection.targetAccountRef,
      requiredScopes: connection.scopes,
      effectiveRisk: "read" as const,
      policySnapshotHash: sha256({
        environment: resolved.release.environment,
        approval: "none",
        risk: "read"
      }),
      expiresAt,
      status: "used" as const
    };
    const snapshot: ResolvedReadSnapshot = {
      ...snapshotBase,
      snapshotHash: this.hashResolvedSnapshot(snapshotBase)
    };
    const permitBase: Omit<ReadExecutionPermit, "signature"> = {
      id: createId("permit"),
      kind: "read",
      taskId: task.id,
      contractId: contract.id,
      contractRevision: contract.revision,
      contractHash: contract.contractHash,
      resolvedInvocationSnapshotId: snapshot.id,
      resolvedInvocationSnapshotHash: snapshot.snapshotHash,
      canonicalInputHash: snapshot.canonicalInputHash,
      capabilityDefinitionId: snapshot.capabilityDefinitionId,
      capabilityDefinitionVersion: snapshot.capabilityDefinitionVersion,
      releaseId: snapshot.releaseId,
      packageDigest: snapshot.packageDigest,
      implementationId: snapshot.implementationId,
      implementationVersion: snapshot.implementationVersion,
      connectionRef: snapshot.connectionRef,
      targetAccountRef: snapshot.targetAccountRef,
      requiredScopes: snapshot.requiredScopes,
      attempt: 1,
      idempotencyKey: action.idempotencyKey,
      expiresAt,
      status: "issued",
      actionIntentId: action.id,
      actionHash: action.actionHash
    };
    const permit: ReadExecutionPermit = { ...permitBase, signature: this.signPermit(permitBase) };
    const running = this.withTaskUpdate(task, { controllerStatus: "running" });
    this.db.transaction(() => {
      this.db.put(ENTITY.actionIntent, action.id, action, { status: action.status });
      this.db.put(ENTITY.resolvedSnapshot, snapshot.id, snapshot, { status: snapshot.status });
      this.db.put(ENTITY.permit, permit.id, permit, { status: permit.status });
      this.db.put(ENTITY.task, running.id, running, { status: running.controllerStatus });
    });
    this.emit(task.id, "action.proposed", {
      actionIntentId: action.id,
      source: action.source,
      ...(action.source.kind === "workflow_node"
        ? { nodeId: action.source.nodeId }
        : { decisionId: action.source.decisionId }),
      risk: "read"
    });
    this.emit(task.id, "permit.issued", { permitId: permit.id, kind: permit.kind });

    try {
      const result = this.invokeRaw(permit);
      const succeeded: ActionIntent = { ...action, status: "succeeded" };
      const returned = this.withTaskUpdate(this.requireTask(task.id), {
        controllerStatus: action.source.kind === "agent_decision" ? "ready" : "running",
        outcomeStatus: "pending"
      });
      this.db.transaction(() => {
        this.db.put(ENTITY.actionIntent, succeeded.id, succeeded, { status: succeeded.status });
        this.db.put(ENTITY.task, returned.id, returned, { status: returned.controllerStatus });
      });
      this.emit(task.id, "action.completed", {
        actionIntentId: action.id,
        status: "succeeded",
        invocationId: result.invocation.id,
        risk: "read"
      });
      return {
        kind: "read_completed",
        task: returned,
        action: succeeded,
        permit: this.requireEntity<ReadExecutionPermit>(ENTITY.permit, permit.id, "PermitNotFound").data,
        invocation: result.invocation,
        output: result.output
      };
    } catch (error) {
      const failed: ActionIntent = { ...action, status: "failed" };
      const returned = this.withTaskUpdate(this.requireTask(task.id), {
        controllerStatus: action.completionPolicy === "return_control" ? "ready" : "stopped",
        outcomeStatus: action.completionPolicy === "return_control" ? "pending" : "failed",
        ...(action.completionPolicy === "return_control" ? {} : { stopReason: this.errorCode(error) })
      });
      this.db.transaction(() => {
        this.db.put(ENTITY.actionIntent, failed.id, failed, { status: failed.status });
        this.db.put(ENTITY.task, returned.id, returned, { status: returned.controllerStatus });
      });
      this.emit(task.id, "action.completed", {
        actionIntentId: action.id,
        status: "failed",
        code: this.errorCode(error),
        risk: "read"
      });
      throw error;
    }
  }

  private createWriteApproval(
    task: Task,
    contract: RuntimeExecutionContract,
    action: ActionIntent,
    resolved: CapabilityExecutionBinding,
    connection: ConnectionBinding,
    adapter: ReturnType<ProviderAdapterRegistry["resolve"]>
  ): RuntimeActionSubmission {
    const readbackRef = resolved.definition.verification.capabilityRef;
    if (!readbackRef) {
      throw new RuntimeError(
        409,
        "VerificationCapabilityMissing",
        `Write capability ${resolved.definition.semanticId} has no readback capability`
      );
    }
    const resolvedRead = this.resolveLockedCapabilityRef(readbackRef, contract.capabilityLock, true);
    if (resolvedRead.definition.risk !== "read") {
      throw new RuntimeError(409, "VerificationCapabilityUnsafe", "Readback verification must use a read capability");
    }
    this.providerAdapters.resolve(resolvedRead);
    const readConnection = this.planConnection(resolvedRead, task, {}, connection.targetAccountRef);
    const assertion = adapter.verificationAssertion({
      writeCapability: resolved,
      readCapability: resolvedRead,
      approvedInput: action.canonicalInput,
      writeConnection: connection,
      readConnection
    });
    const now = this.nowIso();
    const planBase = {
      id: createId("vplan"),
      taskId: task.id,
      contractId: contract.id,
      contractRevision: contract.revision,
      contractHash: contract.contractHash,
      writeCapabilityRef: action.capabilityRef,
      readCapabilityRef: `${resolvedRead.definition.semanticId}@${resolvedRead.definition.version}`,
      readCapabilityDefinitionId: resolvedRead.definition.id,
      readCapabilityContractHash: resolvedRead.definition.contractHash,
      readCapabilityPackageId: resolvedRead.package.id,
      readCapabilityPackageDigest: resolvedRead.package.packageDigest,
      readCapabilityReleaseId: resolvedRead.release.id,
      readConnectionRef: readConnection.connectionRef,
      readTargetAccountRef: readConnection.targetAccountRef,
      readRequiredScopes: readConnection.scopes,
      assertion,
      minimumEvidenceStrength: "strong" as const,
      createdAt: now
    };
    const plan: VerificationPlanSnapshot = { ...planBase, planHash: sha256(planBase) };
    const previewHash = sha256(action.expectedEffect);
    const expiresAt = new Date(this.now().getTime() + 15 * 60_000).toISOString();
    const snapshotBase = {
      kind: "action" as const,
      id: createId("snapshot"),
      taskId: task.id,
      actionIntentId: action.id,
      actionHash: action.actionHash,
      contractId: contract.id,
      contractRevision: contract.revision,
      contractHash: contract.contractHash,
      canonicalInputHash: sha256(action.canonicalInput),
      capabilityDefinitionId: resolved.definition.id,
      capabilityDefinitionVersion: resolved.definition.version,
      releaseId: resolved.release.id,
      packageDigest: resolved.package.packageDigest,
      implementationId: resolved.package.implementation.id,
      implementationVersion: resolved.package.version,
      provider: resolved.package.provider,
      connectionRef: connection.connectionRef,
      targetAccountRef: connection.targetAccountRef,
      requiredScopes: connection.scopes,
      effectiveRisk: resolved.definition.risk,
      effectPreview: action.expectedEffect,
      previewHash,
      verificationPlanRef: plan.id,
      verificationPlanHash: plan.planHash,
      policySnapshotHash: sha256({ environment: resolved.release.environment, approval: "preview_and_confirm" }),
      expiresAt,
      status: "active" as const
    };
    const snapshot: ResolvedActionSnapshot = {
      ...snapshotBase,
      snapshotHash: this.hashResolvedSnapshot(snapshotBase)
    };
    const approval: ApprovalRequest = {
      id: createId("approval"),
      taskId: task.id,
      snapshotId: snapshot.id,
      snapshotHash: snapshot.snapshotHash,
      title: `Approve: ${resolved.definition.name}`,
      description: `Approve this exact ${resolved.package.provider} effect before Morph invokes it.`,
      preview: action.expectedEffect,
      previewHash,
      status: "pending",
      expiresAt
    };
    let waiting = this.withTaskUpdate(task, {
      controllerStatus: "waiting_for_approval",
      approvalIds: [...task.approvalIds, approval.id]
    });
    let nodeRun: WorkflowNodeRun | undefined;
    if (action.source.kind === "workflow_node") {
      const nodeId = action.source.nodeId;
      const workflowContract = this.asWorkflowContract(contract);
      const node = workflowContract.nodes.find((candidate) => candidate.id === nodeId);
      if (!node) throw new RuntimeError(409, "WorkflowInvalid", `Node ${nodeId} is not in the contract`);
      nodeRun = this.makeNodeRun(
        task,
        node,
        "waiting_for_approval",
        action.canonicalInput,
        undefined,
        action.id
      );
      waiting = this.withNodeContext(waiting, node.id, "waiting_for_approval");
    }
    this.db.transaction(() => {
      this.db.put(ENTITY.actionIntent, action.id, action, { status: action.status });
      this.db.put(ENTITY.verificationPlan, plan.id, plan, { status: "active" });
      this.db.put(ENTITY.resolvedSnapshot, snapshot.id, snapshot, { status: snapshot.status });
      this.db.put(ENTITY.approval, approval.id, approval, { status: approval.status });
      if (nodeRun) this.db.put(ENTITY.nodeRun, nodeRun.id, nodeRun, { status: nodeRun.status });
      this.db.put(ENTITY.task, waiting.id, waiting, { status: waiting.controllerStatus });
    });
    this.emit(task.id, "action.proposed", {
      actionIntentId: action.id,
      source: action.source,
      ...(action.source.kind === "workflow_node"
        ? { nodeId: action.source.nodeId }
        : { decisionId: action.source.decisionId }),
      risk: resolved.definition.risk
    });
    this.emit(task.id, "approval.required", { approval });
    return { kind: "approval_required", task: waiting, action, approval };
  }

  private createActionPermit(
    task: Task,
    snapshot: ResolvedActionSnapshot,
    approvalRef: string
  ): ActionExecutionPermit {
    const permitBase: Omit<ActionExecutionPermit, "signature"> = {
      id: createId("permit"),
      kind: "action",
      taskId: task.id,
      contractId: snapshot.contractId,
      contractRevision: snapshot.contractRevision,
      contractHash: snapshot.contractHash,
      resolvedInvocationSnapshotId: snapshot.id,
      resolvedInvocationSnapshotHash: snapshot.snapshotHash,
      canonicalInputHash: snapshot.canonicalInputHash,
      capabilityDefinitionId: snapshot.capabilityDefinitionId,
      capabilityDefinitionVersion: snapshot.capabilityDefinitionVersion,
      releaseId: snapshot.releaseId,
      packageDigest: snapshot.packageDigest,
      implementationId: snapshot.implementationId,
      implementationVersion: snapshot.implementationVersion,
      connectionRef: snapshot.connectionRef,
      targetAccountRef: snapshot.targetAccountRef,
      requiredScopes: snapshot.requiredScopes,
      verificationPlanHash: snapshot.verificationPlanHash,
      attempt: 1,
      idempotencyKey: sha256({ actionIntentId: snapshot.actionIntentId, input: snapshot.canonicalInputHash }),
      expiresAt: snapshot.expiresAt,
      status: "issued",
      actionIntentId: snapshot.actionIntentId,
      actionHash: snapshot.actionHash,
      approvalRef
    };
    return { ...permitBase, signature: this.signPermit(permitBase) };
  }

  private invokeRaw(permit: ExecutionPermit): RawInvocationResult {
    this.assertPermitSignature(permit);
    const snapshot = this.requireSnapshot<ResolvedInvocationSnapshot>(
      permit.resolvedInvocationSnapshotId,
      permit.kind
    );
    if (snapshot.snapshotHash !== permit.resolvedInvocationSnapshotHash) {
      throw new RuntimeError(409, "PermitSnapshotMismatch", "Permit snapshot hash does not match stored snapshot");
    }

    const input = this.permitInput(permit);
    if (sha256(input) !== permit.canonicalInputHash) {
      throw new RuntimeError(409, "PermitInputMismatch", "Permit input hash does not match canonical input");
    }
    const capability = this.assertPermitCapabilityBinding(permit);
    const invocation: Invocation = {
      id: createId("invocation"),
      taskId: permit.taskId,
      permitId: permit.id,
      kind: permit.kind,
      capabilityRef: `${capability.definition.semanticId}@${capability.definition.version}`,
      canonicalInput: input,
      status: "running",
      startedAt: this.nowIso()
    };

    this.db.transaction(() => {
      const currentPermit = this.requireEntity<ExecutionPermit>(ENTITY.permit, permit.id, "PermitNotFound").data;
      if (currentPermit.status !== "issued") {
        throw new RuntimeError(409, "PermitAlreadyUsed", `Permit is ${currentPermit.status}`);
      }
      const task = this.requireTask(permit.taskId);
      this.assertActiveContract(task, permit.contractId, permit.contractRevision, permit.contractHash);
      if (permit.kind === "action" && snapshot.kind === "action") {
        this.assertVerificationPathAvailable(task, snapshot);
      }
      this.assertPermitCapabilityBinding(permit);
      this.assertPermitBudgetAvailable(task, permit);
      const ledgerEntity = this.db.get<RuntimeBudgetLedger>(ENTITY.budget, permit.taskId);
      const ledger: RuntimeBudgetLedger = ledgerEntity?.data ?? {
        id: permit.taskId,
        taskId: permit.taskId,
        actionCalls: 0,
        verificationCalls: 0,
        updatedAt: this.nowIso()
      };
      const nextLedger: RuntimeBudgetLedger = {
        ...ledger,
        actionCalls: ledger.actionCalls + (permit.kind === "action" || permit.kind === "read" ? 1 : 0),
        verificationCalls: ledger.verificationCalls + (permit.kind === "verification" ? 1 : 0),
        updatedAt: this.nowIso()
      };
      this.db.put(ENTITY.permit, permit.id, { ...currentPermit, status: "claimed" }, { status: "claimed" });
      this.db.put(ENTITY.budget, nextLedger.id, nextLedger, { status: "active" });
      this.db.put(ENTITY.invocation, invocation.id, invocation, { status: invocation.status });
    });
    this.emit(permit.taskId, "permit.claimed", { permitId: permit.id, invocationId: invocation.id });
    this.emit(permit.taskId, "invocation.started", {
      invocationId: invocation.id,
      kind: invocation.kind,
      capabilityDefinitionId: permit.capabilityDefinitionId
    });

    try {
      // Re-resolve from the permit-bound, integrity-checked package after the
      // one-shot permit has been claimed. No semantic-ID dispatch occurs here.
      const executionCapability = this.assertPermitCapabilityBinding(permit);
      const adapter = this.providerAdapters.resolve(executionCapability);
      const connectionBinding = this.connectionBindingFromPermit(permit);
      const handle = this.connectionResolver.resolve(connectionBinding, executionCapability);
      let output: unknown;
      try {
        this.assertResolvedConnectionHandle(handle, connectionBinding, executionCapability);
        output = adapter.invoke({
          capability: executionCapability,
          input,
          connection: handle,
          permit
        });
      } finally {
        try {
          this.connectionResolver.release(handle);
        } catch (releaseError) {
          // Never include the handle or its opaque payload in the event stream.
          this.emit(permit.taskId, "connection.release_failed", {
            permitId: permit.id,
            code: this.errorCode(releaseError)
          });
        }
      }

      const outputIssues = this.jsonSchemaIssues(
        executionCapability.definition.outputSchema,
        output,
        `${executionCapability.definition.semanticId}.output`
      );
      if (outputIssues.length) {
        throw new RuntimeError(
          502,
          "CapabilityOutputInvalid",
          `Provider output does not satisfy ${executionCapability.definition.semanticId}@${executionCapability.definition.version}`,
          { issues: outputIssues }
        );
      }

      const completed: Invocation = {
        ...invocation,
        status: "succeeded",
        output,
        completedAt: this.nowIso()
      };
      this.db.transaction(() => {
        this.db.put(ENTITY.permit, permit.id, { ...permit, status: "consumed" }, { status: "consumed" });
        this.db.put(ENTITY.invocation, completed.id, completed, { status: completed.status });
      });
      this.emit(permit.taskId, "invocation.succeeded", { invocationId: invocation.id, kind: permit.kind });
      return { invocation: completed, output };
    } catch (error) {
      const unknown = error instanceof UnknownProviderOutcomeError;
      const completed: Invocation = {
        ...invocation,
        status: unknown ? "unknown" : "failed",
        error: {
          code: unknown ? "UnknownProviderOutcome" : this.errorCode(error),
          message: this.errorMessage(error)
        },
        completedAt: this.nowIso()
      };
      this.db.transaction(() => {
        this.db.put(ENTITY.permit, permit.id, { ...permit, status: "consumed" }, { status: "consumed" });
        this.db.put(ENTITY.invocation, completed.id, completed, { status: completed.status });
      });
      this.emit(permit.taskId, unknown ? "invocation.unknown" : "invocation.failed", {
        invocationId: invocation.id,
        error: completed.error
      });
      throw error;
    }
  }

  private verifyAndFinalize(permit: ActionExecutionPermit, result: RawInvocationResult): Task {
    const action = this.requireEntity<ActionIntent>(ENTITY.actionIntent, permit.actionIntentId, "ActionIntentNotFound").data;
    this.assertActionIntentIntegrity(action);
    const writeCapability = this.assertPermitCapabilityBinding(permit);
    const adapter = this.providerAdapters.resolve(writeCapability);
    const actionSnapshot = this.requireSnapshot<ResolvedActionSnapshot>(
      permit.resolvedInvocationSnapshotId,
      "action"
    );
    const plan = this.requireEntity<VerificationPlanSnapshot>(
      ENTITY.verificationPlan,
      actionSnapshot.verificationPlanRef,
      "VerificationPlanNotFound"
    ).data;
    const { planHash, ...planBase } = plan;
    if (planHash !== sha256(planBase) || actionSnapshot.verificationPlanHash !== planHash) {
      throw new RuntimeError(409, "VerificationPlanIntegrityInvalid", "Verification plan no longer matches its hash");
    }
    const task = this.updateTask(this.requireTask(permit.taskId), { controllerStatus: "verifying" });
    const resolvedRead = this.assertVerificationPathAvailable(task, actionSnapshot);
    const writeConnection = this.connectionBindingFromPermit(permit);
    const readConnection: ConnectionBinding = {
      connectionRef: plan.readConnectionRef,
      targetAccountRef: plan.readTargetAccountRef,
      scopes: [...plan.readRequiredScopes]
    };
    let readInput: Record<string, unknown>;
    try {
      readInput = adapter.buildReadbackInput({
        writeCapability,
        readCapability: resolvedRead,
        approvedInput: action.canonicalInput,
        writeConnection,
        readConnection,
        effectOutput: result.output,
        assertion: plan.assertion
      });
    } catch (error) {
      const detail = this.errorMessage(error);
      return this.recordFailedVerification(
        permit,
        result.invocation,
        detail,
        undefined,
        adapter.receiptSummary({
          outcome: "verification_failed",
          approvedInput: action.canonicalInput,
          effectOutput: result.output,
          detail
        })
      );
    }
    const intentBase = {
      id: createId("verify_intent"),
      taskId: task.id,
      contractId: task.contractId,
      contractRevision: task.contractRevision,
      contractHash: task.contractHash,
      planRef: plan.id,
      planHash: plan.planHash,
      scope: "action" as const,
      parentExecutionPermitId: permit.id,
      capabilityRef: `${resolvedRead.definition.semanticId}@${resolvedRead.definition.version}`,
      canonicalInput: readInput,
      createdAt: this.nowIso()
    };
    const verificationIntent: VerificationIntent = { ...intentBase, intentHash: sha256(intentBase) };
    const snapshotBase = {
      kind: "verification" as const,
      id: createId("snapshot"),
      taskId: task.id,
      verificationIntentId: verificationIntent.id,
      verificationIntentHash: verificationIntent.intentHash,
      contractId: task.contractId,
      contractRevision: task.contractRevision,
      contractHash: task.contractHash,
      canonicalInputHash: sha256(readInput),
      capabilityDefinitionId: resolvedRead.definition.id,
      capabilityDefinitionVersion: resolvedRead.definition.version,
      releaseId: resolvedRead.release.id,
      packageDigest: resolvedRead.package.packageDigest,
      implementationId: resolvedRead.package.implementation.id,
      implementationVersion: resolvedRead.package.version,
      provider: resolvedRead.package.provider,
      connectionRef: readConnection.connectionRef,
      targetAccountRef: readConnection.targetAccountRef,
      requiredScopes: readConnection.scopes,
      effectiveRisk: "read" as const,
      verificationPlanRef: plan.id,
      verificationPlanHash: plan.planHash,
      policySnapshotHash: sha256({ verification: true, scope: "action" }),
      expiresAt: new Date(this.now().getTime() + 5 * 60_000).toISOString(),
      status: "used" as const
    };
    const snapshot: ResolvedVerificationSnapshot = {
      ...snapshotBase,
      snapshotHash: this.hashResolvedSnapshot(snapshotBase)
    };
    const permitBase: Omit<VerificationExecutionPermit, "signature"> = {
      id: createId("permit"),
      kind: "verification",
      taskId: task.id,
      contractId: task.contractId,
      contractRevision: task.contractRevision,
      contractHash: task.contractHash,
      resolvedInvocationSnapshotId: snapshot.id,
      resolvedInvocationSnapshotHash: snapshot.snapshotHash,
      canonicalInputHash: snapshot.canonicalInputHash,
      capabilityDefinitionId: snapshot.capabilityDefinitionId,
      capabilityDefinitionVersion: snapshot.capabilityDefinitionVersion,
      releaseId: snapshot.releaseId,
      packageDigest: snapshot.packageDigest,
      implementationId: snapshot.implementationId,
      implementationVersion: snapshot.implementationVersion,
      connectionRef: snapshot.connectionRef,
      targetAccountRef: snapshot.targetAccountRef,
      requiredScopes: snapshot.requiredScopes,
      verificationPlanHash: plan.planHash,
      attempt: 1,
      idempotencyKey: sha256({ verificationIntentId: verificationIntent.id }),
      expiresAt: snapshot.expiresAt,
      status: "issued",
      verificationIntentId: verificationIntent.id,
      verificationIntentHash: verificationIntent.intentHash,
      verificationRunScope: "action",
      parentExecutionPermitId: permit.id,
      verificationPlanRef: plan.id
    };
    const verificationPermit: VerificationExecutionPermit = {
      ...permitBase,
      signature: this.signPermit(permitBase)
    };

    this.db.transaction(() => {
      this.db.put(ENTITY.verificationIntent, verificationIntent.id, verificationIntent, { status: "pending" });
      this.db.put(ENTITY.resolvedSnapshot, snapshot.id, snapshot, { status: snapshot.status });
      this.db.put(ENTITY.permit, verificationPermit.id, verificationPermit, { status: verificationPermit.status });
    });
    this.emit(task.id, "verification.started", {
      verificationIntentId: verificationIntent.id,
      permitId: verificationPermit.id,
      parentInvocationId: result.invocation.id
    });

    let readbackResult: RawInvocationResult;
    try {
      readbackResult = this.invokeRaw(verificationPermit);
    } catch (error) {
      const detail = this.errorMessage(error);
      return this.recordFailedVerification(
        permit,
        result.invocation,
        detail,
        undefined,
        adapter.receiptSummary({
          outcome: "verification_failed",
          approvedInput: action.canonicalInput,
          effectOutput: result.output,
          detail
        })
      );
    }
    let verification: ProviderVerificationResult;
    try {
      verification = adapter.verifyReadback({
        writeCapability,
        readCapability: resolvedRead,
        approvedInput: action.canonicalInput,
        writeConnection,
        readConnection,
        effectOutput: result.output,
        assertion: plan.assertion,
        readbackInput: readInput,
        readbackOutput: readbackResult.output
      });
    } catch (error) {
      const detail = this.errorMessage(error);
      return this.recordFailedVerification(
        permit,
        result.invocation,
        detail,
        undefined,
        adapter.receiptSummary({
          outcome: "verification_failed",
          approvedInput: action.canonicalInput,
          effectOutput: result.output,
          readbackOutput: readbackResult.output,
          detail
        })
      );
    }
    if (verification.assertion !== plan.assertion) {
      throw new RuntimeError(
        409,
        "VerificationAssertionMismatch",
        "Provider adapter returned a different assertion than the approved verification plan"
      );
    }
    const verificationRunId = createId("verify_run");
    const evidence: RuntimeEvidence = {
      id: createId("evidence"),
      taskId: task.id,
      verificationRunId,
      label: verification.evidence.label,
      value: verification.evidence.value,
      strength: verification.evidence.strength,
      createdAt: this.nowIso()
    };
    const verificationRun: VerificationRun = {
      id: verificationRunId,
      taskId: task.id,
      scope: "action",
      verificationIntentId: verificationIntent.id,
      parentInvocationId: result.invocation.id,
      readbackInvocationId: readbackResult.invocation.id,
      status: verification.passed ? "verified" : "failed",
      assertionResults: [
        {
          assertion: verification.assertion,
          passed: verification.passed,
          detail: verification.detail
        }
      ],
      evidenceIds: [evidence.id],
      createdAt: this.nowIso()
    };
    this.db.transaction(() => {
      this.db.put(ENTITY.evidence, evidence.id, evidence, {
        status: verification.passed ? "verified" : "failed"
      });
      this.db.put(ENTITY.verificationRun, verificationRun.id, verificationRun, { status: verificationRun.status });
      this.db.put(
        ENTITY.verificationIntent,
        verificationIntent.id,
        verificationIntent,
        { status: verificationRun.status }
      );
    });

    if (!verification.passed) {
      return this.recordFailedVerification(
        permit,
        result.invocation,
        verification.detail,
        evidence,
        verification.receiptSummary
      );
    }
    return this.finalizeVerifiedTask(
      permit,
      result.invocation,
      readbackResult.invocation,
      evidence,
      result.output,
      verification.receiptSummary
    );
  }

  private finalizeVerifiedTask(
    permit: ActionExecutionPermit,
    writeInvocation: Invocation,
    readInvocation: Invocation,
    evidence: RuntimeEvidence,
    effectOutput: unknown,
    receiptSummary: string
  ): Task {
    let task = this.requireTask(permit.taskId);
    const contract = this.requireRuntimeContract(task);
    const action = this.requireEntity<ActionIntent>(ENTITY.actionIntent, permit.actionIntentId, "ActionIntentNotFound").data;
    if (action.source.kind === "workflow_node") {
      const nodeId = action.source.nodeId;
      const workflowContract = this.asWorkflowContract(contract);
      const writeNode = workflowContract.nodes.find((node) => node.id === nodeId);
      if (writeNode) {
        task = this.setNodeResult(task, writeNode, "verified", effectOutput, action.id, writeInvocation.id);
      }

      for (const node of workflowContract.nodes) {
        if (node.kind === "verification" && node.dependsOn.includes(nodeId)) {
          task = this.setNodeResult(task, node, "verified", { evidenceId: evidence.id });
          this.emit(task.id, "node.verified", { nodeId: node.id, evidenceId: evidence.id });
        }
      }
      for (const node of workflowContract.nodes) {
        if (node.kind === "result" && node.dependsOn.every((dependency) => this.isNodeComplete(task, dependency))) {
          const outputProperties = this.asRecord(workflowContract.outputSchema.properties);
          let resultOutput: Record<string, unknown> = { effect: effectOutput };
          if (Object.prototype.hasOwnProperty.call(outputProperties, "eventId")) {
            const effect = this.asRecord(effectOutput);
            const eventId = this.nonEmptyString(effect.eventId)
              ? effect.eventId
              : this.nonEmptyString(effect.id)
                ? effect.id
                : undefined;
            if (!eventId) {
              throw new RuntimeError(
                409,
                "WorkflowResultBindingFailed",
                "Verified calendar effect did not return the event ID required by the Workflow contract"
              );
            }
            resultOutput = { eventId, verificationStatus: "verified" };
          }
          const resultIssues = this.jsonSchemaIssues(workflowContract.outputSchema, resultOutput, "result");
          if (resultIssues.length) {
            throw new RuntimeError(
              409,
              "WorkflowOutputInvalid",
              "Verified effect could not be projected into the Workflow output contract",
              { issues: resultIssues }
            );
          }
          task = this.setNodeResult(task, node, "succeeded", resultOutput);
        }
      }
    }

    if (action.completionPolicy === "return_control") {
      task = this.withTaskUpdate(task, {
        controllerStatus: "ready",
        outcomeStatus: "pending",
        currentNodeId: undefined
      });
      this.db.transaction(() => {
        this.db.put(ENTITY.actionIntent, action.id, { ...action, status: "succeeded" }, { status: "succeeded" });
        this.db.put(ENTITY.task, task.id, task, { status: task.controllerStatus });
      });
      this.emit(task.id, "verification.completed", { status: "verified", evidenceId: evidence.id });
      this.emit(task.id, "action.completed", {
        actionIntentId: action.id,
        status: "succeeded",
        writeInvocationId: writeInvocation.id,
        readInvocationId: readInvocation.id,
        evidenceId: evidence.id
      });
      this.emit(task.id, "control.returned", { actionIntentId: action.id });
      return task;
    }

    task = this.withTaskUpdate(task, {
      controllerStatus: "stopped",
      outcomeStatus: "verified",
      stopReason: "completion_checked",
      currentNodeId: undefined
    });
    const receipt = this.buildReceipt(
      task,
      receiptSummary,
      [action.id],
      [writeInvocation.id, readInvocation.id],
      [evidence]
    );
    task = { ...task, receiptId: receipt.id, updatedAt: this.nowIso() };
    this.db.transaction(() => {
      this.db.put(ENTITY.actionIntent, action.id, { ...action, status: "succeeded" }, { status: "succeeded" });
      this.db.put(ENTITY.receipt, receipt.id, receipt, { status: receipt.outcomeStatus });
      this.db.put(ENTITY.task, task.id, task, { status: task.controllerStatus });
    });
    this.emit(task.id, "verification.completed", { status: "verified", evidenceId: evidence.id });
    this.emit(task.id, "receipt.created", { receiptId: receipt.id, outcomeStatus: receipt.outcomeStatus });
    this.emit(task.id, "task.completed", { outcomeStatus: task.outcomeStatus });
    return task;
  }

  private recordUnknownOutcome(permit: ActionExecutionPermit, error: UnknownProviderOutcomeError): Task {
    const action = this.requireEntity<ActionIntent>(ENTITY.actionIntent, permit.actionIntentId, "ActionIntentNotFound").data;
    const adapter = this.providerAdapters.resolve(this.assertPermitCapabilityBinding(permit));
    let task = this.requireTask(permit.taskId);
    if (action.source.kind === "workflow_node") {
      const nodeId = action.source.nodeId;
      const contract = this.requireWorkflowContract(task);
      const node = contract.nodes.find((candidate) => candidate.id === nodeId);
      if (node) task = this.setNodeResult(task, node, "unknown", { possibleEventId: error.eventId }, action.id);
    }
    task = this.withTaskUpdate(task, {
      controllerStatus: "stopped",
      outcomeStatus: "unknown",
      stopReason: "unknown_provider_outcome"
    });
    this.db.put(ENTITY.actionIntent, action.id, { ...action, status: "unknown" }, { status: "unknown" });
    this.createTerminalReceipt(
      task,
      adapter.receiptSummary({
        outcome: "unknown",
        approvedInput: action.canonicalInput,
        detail: error.message
      }),
      [action.id],
      this.invocationIdsForPermit(permit.id)
    );
    this.emit(task.id, "task.stopped", { outcomeStatus: "unknown", stopReason: task.stopReason });
    return this.requireTask(task.id);
  }

  private recordFailedInvocation(permit: ActionExecutionPermit, error: unknown): Task {
    const action = this.requireEntity<ActionIntent>(ENTITY.actionIntent, permit.actionIntentId, "ActionIntentNotFound").data;
    const adapter = this.providerAdapters.resolve(this.assertPermitCapabilityBinding(permit));
    if (action.completionPolicy === "return_control") {
      const task = this.withTaskUpdate(this.requireTask(permit.taskId), {
        controllerStatus: "ready",
        outcomeStatus: "pending",
        currentNodeId: undefined
      });
      this.db.transaction(() => {
        this.db.put(ENTITY.actionIntent, action.id, { ...action, status: "failed" }, { status: "failed" });
        this.db.put(ENTITY.task, task.id, task, { status: task.controllerStatus });
      });
      this.emit(task.id, "action.completed", {
        actionIntentId: action.id,
        status: "failed",
        code: this.errorCode(error)
      });
      this.emit(task.id, "control.returned", { actionIntentId: action.id });
      return task;
    }
    let task = this.requireTask(permit.taskId);
    task = this.withTaskUpdate(task, {
      controllerStatus: "stopped",
      outcomeStatus: "failed",
      stopReason: this.errorCode(error)
    });
    this.db.put(ENTITY.actionIntent, action.id, { ...action, status: "failed" }, { status: "failed" });
    this.createTerminalReceipt(
      task,
      adapter.receiptSummary({
        outcome: "effect_failed",
        approvedInput: action.canonicalInput,
        detail: this.errorMessage(error)
      }),
      [action.id],
      this.invocationIdsForPermit(permit.id)
    );
    this.emit(task.id, "task.stopped", { outcomeStatus: "failed", stopReason: task.stopReason });
    return this.requireTask(task.id);
  }

  private recordFailedVerification(
    permit: ActionExecutionPermit,
    invocation: Invocation,
    detail: string,
    evidence?: RuntimeEvidence,
    receiptSummary?: string
  ): Task {
    const action = this.requireEntity<ActionIntent>(ENTITY.actionIntent, permit.actionIntentId, "ActionIntentNotFound").data;
    if (action.completionPolicy === "return_control") {
      const task = this.withTaskUpdate(this.requireTask(permit.taskId), {
        controllerStatus: "ready",
        outcomeStatus: "pending",
        currentNodeId: undefined
      });
      this.db.transaction(() => {
        this.db.put(ENTITY.actionIntent, action.id, { ...action, status: "failed" }, { status: "failed" });
        this.db.put(ENTITY.task, task.id, task, { status: task.controllerStatus });
      });
      this.emit(task.id, "verification.completed", { status: "failed", detail });
      this.emit(task.id, "action.completed", {
        actionIntentId: action.id,
        status: "failed",
        reason: "verification_failed",
        ...(evidence ? { evidenceId: evidence.id } : {})
      });
      this.emit(task.id, "control.returned", { actionIntentId: action.id });
      return task;
    }
    const task = this.withTaskUpdate(this.requireTask(permit.taskId), {
      controllerStatus: "stopped",
      outcomeStatus: "failed",
      stopReason: "verification_failed"
    });
    this.createTerminalReceipt(
      task,
      receiptSummary ?? `Provider effect could not be verified: ${detail}`,
      [action.id],
      [invocation.id],
      evidence ? [evidence] : []
    );
    this.emit(task.id, "verification.completed", { status: "failed", detail });
    return this.requireTask(task.id);
  }

  private createTerminalReceipt(
    task: Task,
    summary: string,
    actionIntentIds: string[],
    invocationIds: string[],
    evidence: RuntimeEvidence[] = []
  ): Receipt {
    const receipt = this.buildReceipt(task, summary, actionIntentIds, invocationIds, evidence);
    const persistedTask: Task = { ...task, receiptId: receipt.id, updatedAt: this.nowIso() };
    this.db.transaction(() => {
      this.db.put(ENTITY.receipt, receipt.id, receipt, { status: receipt.outcomeStatus });
      this.db.put(ENTITY.task, persistedTask.id, persistedTask, { status: persistedTask.controllerStatus });
    });
    this.emit(task.id, "receipt.created", { receiptId: receipt.id, outcomeStatus: receipt.outcomeStatus });
    return receipt;
  }

  private buildReceipt(
    task: Task,
    summary: string,
    actionIntentIds: string[],
    invocationIds: string[],
    evidence: RuntimeEvidence[],
    additionalArtifactHashes: Record<string, string> = {}
  ): Receipt {
    const createdAt = this.nowIso();
    const contract = this.requireRuntimeContract(task);
    const workflowContract = contract.mode === "workflow" ? this.asWorkflowContract(contract) : undefined;
    const receiptBase = {
      id: createId("receipt"),
      taskId: task.id,
      runtimeMode: task.mode,
      outcomeStatus: task.outcomeStatus,
      summary,
      actionIntentIds,
      approvalIds: task.approvalIds,
      invocationIds,
      evidence: evidence.map(({ label, value, strength }) => ({ label, value, strength })),
      artifactHashes: {
        contract: task.contractHash,
        ...(workflowContract
          ? {
              releaseBundle: workflowContract.releaseBundleHash,
              workflowPackage: workflowContract.workflowPackageHash
            }
          : { capabilityLock: sha256(contract.capabilityLock) }),
        ...(actionIntentIds.length ? { actions: sha256(actionIntentIds) } : {}),
        ...additionalArtifactHashes
      },
      createdAt
    };
    return { ...receiptBase, integrity: `hmac-sha256:${signHmac(receiptBase, this.permitSecret)}` };
  }

  private assertActionSource(
    task: Task,
    contract: RuntimeExecutionContract,
    source: SubmitRuntimeActionInput["source"]
  ): void {
    if (source.kind === "workflow_node") {
      if (task.mode !== "workflow" || contract.mode !== "workflow") {
        throw new RuntimeError(403, "ActionSourceModeMismatch", "Workflow node source requires a Workflow task");
      }
      if (!this.asWorkflowContract(contract).nodes.some((node) => node.id === source.nodeId)) {
        throw new RuntimeError(403, "ActionSourceUnknown", `Workflow node ${source.nodeId} is not in the contract`);
      }
      return;
    }
    if (source.kind !== "agent_decision") {
      throw new RuntimeError(400, "ActionSourceInvalid", "Action source kind is not supported");
    }
    if (task.mode !== "agent" || contract.mode !== "agent") {
      throw new RuntimeError(403, "ActionSourceModeMismatch", "Agent decision source requires an Agent task");
    }
    if (!this.nonEmptyString(source.decisionId) || source.decisionId.length > 200) {
      throw new RuntimeError(400, "ActionSourceInvalid", "Agent decision ID must contain 1 to 200 characters");
    }
  }

  private assertActionRequestStrings(input: SubmitRuntimeActionInput): void {
    if (input.completionPolicy !== "stop_task" && input.completionPolicy !== "return_control") {
      throw new RuntimeError(400, "ActionCompletionPolicyInvalid", "Action completion policy is not supported");
    }
    if (!this.nonEmptyString(input.capabilityRef) || input.capabilityRef.trim().length > 200) {
      throw new RuntimeError(400, "CapabilityRefInvalid", "Capability reference must contain 1 to 200 characters");
    }
    if (!this.nonEmptyString(input.rationaleSummary) || input.rationaleSummary.trim().length > 500) {
      throw new RuntimeError(400, "ActionRationaleInvalid", "Rationale summary must contain 1 to 500 characters");
    }
    if (!this.nonEmptyString(input.idempotencyKey) || input.idempotencyKey.length > 200) {
      throw new RuntimeError(400, "ActionIdempotencyKeyInvalid", "Idempotency key must contain 1 to 200 characters");
    }
    this.assertBoundedJson(input.canonicalInput, "canonicalInput");
  }

  private assertBoundedJson(value: unknown, label: string): void {
    let nodes = 0;
    const visit = (candidate: unknown, depth: number): void => {
      nodes += 1;
      if (nodes > 2_000 || depth > 12) {
        throw new RuntimeError(400, "ActionInputTooComplex", `${label} exceeds the runtime complexity limit`);
      }
      if (candidate === null || typeof candidate === "boolean") return;
      if (typeof candidate === "number") {
        if (!Number.isFinite(candidate)) {
          throw new RuntimeError(400, "ActionInputInvalid", `${label} contains a non-finite number`);
        }
        return;
      }
      if (typeof candidate === "string") {
        if (candidate.length > 16_384) {
          throw new RuntimeError(400, "ActionInputTooLarge", `${label} contains an oversized string`);
        }
        return;
      }
      if (Array.isArray(candidate)) {
        for (const item of candidate) visit(item, depth + 1);
        return;
      }
      if (!candidate || typeof candidate !== "object" || Object.getPrototypeOf(candidate) !== Object.prototype) {
        throw new RuntimeError(400, "ActionInputInvalid", `${label} must contain only plain JSON values`);
      }
      for (const [key, child] of Object.entries(candidate as Record<string, unknown>)) {
        if (key.length > 256) throw new RuntimeError(400, "ActionInputInvalid", `${label} contains an oversized key`);
        visit(child, depth + 1);
      }
    };
    visit(value, 0);
    const serialized = JSON.stringify(value);
    if (Buffer.byteLength(serialized, "utf8") > 64 * 1024) {
      throw new RuntimeError(400, "ActionInputTooLarge", `${label} exceeds 64 KiB`);
    }
  }

  private actionRequestHash(input: SubmitRuntimeActionInput): string {
    return sha256({
      taskId: input.taskId,
      source: input.source,
      capabilityRef: input.capabilityRef.trim(),
      canonicalInput: input.canonicalInput,
      rationaleSummary: input.rationaleSummary.trim(),
      idempotencyKey: input.idempotencyKey,
      completionPolicy: input.completionPolicy
    });
  }

  private replayActionSubmission(task: Task, action: ActionIntent): RuntimeActionSubmission {
    this.assertActionIntentIntegrity(action);
    const approval = this.approvalForAction(action.id);
    if (approval) return { kind: "approval_required", task: this.requireTask(task.id), action, approval };
    const permit = this.db
      .list<ReadExecutionPermit>(ENTITY.permit)
      .map((entity) => entity.data)
      .find((candidate) => candidate.kind === "read" && candidate.actionIntentId === action.id);
    const invocation = permit
      ? this.db
          .list<Invocation>(ENTITY.invocation)
          .map((entity) => entity.data)
          .find((candidate) => candidate.permitId === permit.id && candidate.status === "succeeded")
      : undefined;
    if (!permit || !invocation) {
      throw new RuntimeError(409, "ActionReplayUnavailable", `Action ${action.id} has no replayable successful result`);
    }
    return {
      kind: "read_completed",
      task: this.requireTask(task.id),
      action,
      permit,
      invocation,
      output: invocation.output
    };
  }

  private approvalForAction(actionIntentId: string): ApprovalRequest | undefined {
    const snapshotIds = new Set(
      this.db
        .list<ResolvedActionSnapshot>(ENTITY.resolvedSnapshot)
        .map((entity) => entity.data)
        .filter((snapshot) => snapshot.kind === "action" && snapshot.actionIntentId === actionIntentId)
        .map((snapshot) => snapshot.id)
    );
    return this.db
      .list<ApprovalRequest>(ENTITY.approval)
      .map((entity) => entity.data)
      .find((approval) => snapshotIds.has(approval.snapshotId));
  }

  private validateCapabilityInput(schema: Record<string, unknown>, input: Record<string, unknown>): void {
    const issues = this.jsonSchemaIssues(schema, input, "input");
    if (issues.length) {
      throw new RuntimeError(400, "CapabilityInputInvalid", "Action input does not satisfy the capability contract", {
        issues
      });
    }
  }

  private jsonSchemaIssues(schema: Record<string, unknown>, value: unknown, path: string): string[] {
    const allOf = Array.isArray(schema.allOf)
      ? schema.allOf.filter(
          (item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item)
        )
      : [];
    if (allOf.length) {
      const base = { ...schema };
      delete base.allOf;
      const objectBranches = allOf.every(
        (branch) => branch.type === "object" || (branch.type === undefined && branch.properties !== undefined)
      );
      if (objectBranches && (base.type === undefined || base.type === "object")) {
        const sources = [base, ...allOf];
        const properties: Record<string, unknown> = {};
        const required = new Set<string>();
        let additionalProperties: unknown = base.additionalProperties;
        for (const source of sources) {
          const sourceProperties = this.asRecord(source.properties);
          for (const [key, child] of Object.entries(sourceProperties)) {
            properties[key] = properties[key] === undefined
              ? child
              : { allOf: [properties[key], child] };
          }
          for (const key of Array.isArray(source.required) ? source.required : []) {
            if (typeof key === "string") required.add(key);
          }
          if (source.additionalProperties === false) additionalProperties = false;
        }
        return this.jsonSchemaIssues(
          {
            ...base,
            type: "object",
            properties,
            ...(required.size ? { required: [...required] } : {}),
            ...(additionalProperties !== undefined ? { additionalProperties } : {})
          },
          value,
          path
        );
      }
      return [
        ...(Object.keys(base).length ? this.jsonSchemaIssues(base, value, path) : []),
        ...allOf.flatMap((branch) => this.jsonSchemaIssues(branch, value, path))
      ];
    }

    if (schema.nullable === true && value === null) return [];
    const issues: string[] = [];
    if (Object.prototype.hasOwnProperty.call(schema, "const") && !this.jsonValuesEqual(value, schema.const)) {
      issues.push(`${path} must equal ${JSON.stringify(schema.const)}`);
    }
    if (
      Array.isArray(schema.enum)
      && !schema.enum.some((candidate) => this.jsonValuesEqual(candidate, value))
    ) {
      issues.push(`${path} must be one of ${schema.enum.map((item) => JSON.stringify(item)).join(", ")}`);
    }
    if (Array.isArray(schema.anyOf)) {
      const variants = schema.anyOf.filter(
        (item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item)
      );
      if (variants.length && !variants.some((variant) => this.jsonSchemaIssues(variant, value, path).length === 0)) {
        issues.push(`${path} must satisfy at least one allowed schema`);
      }
    }
    if (Array.isArray(schema.oneOf)) {
      const variants = schema.oneOf.filter(
        (item): item is Record<string, unknown> => Boolean(item) && typeof item === "object" && !Array.isArray(item)
      );
      const matches = variants.filter((variant) => this.jsonSchemaIssues(variant, value, path).length === 0).length;
      if (variants.length && matches !== 1) issues.push(`${path} must satisfy exactly one allowed schema`);
    }

    const type = schema.type;
    if (type === "object" || (type === undefined && schema.properties !== undefined)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) {
        issues.push(`${path} must be an object`);
        return issues;
      }
      const record = value as Record<string, unknown>;
      const properties = this.asRecord(schema.properties);
      const required = Array.isArray(schema.required)
        ? schema.required.filter((item): item is string => typeof item === "string")
        : [];
      for (const key of required) {
        if (!Object.prototype.hasOwnProperty.call(record, key) || record[key] === undefined) {
          issues.push(`${path}.${key} is required`);
        }
      }
      if (schema.additionalProperties === false) {
        for (const key of Object.keys(record)) {
          if (!Object.prototype.hasOwnProperty.call(properties, key)) issues.push(`${path}.${key} is not allowed`);
        }
      } else if (schema.additionalProperties && typeof schema.additionalProperties === "object" && !Array.isArray(schema.additionalProperties)) {
        for (const [key, child] of Object.entries(record)) {
          if (!Object.prototype.hasOwnProperty.call(properties, key)) {
            issues.push(...this.jsonSchemaIssues(schema.additionalProperties as Record<string, unknown>, child, `${path}.${key}`));
          }
        }
      }
      for (const [key, childSchema] of Object.entries(properties)) {
        if (
          !Object.prototype.hasOwnProperty.call(record, key)
          || !childSchema
          || typeof childSchema !== "object"
          || Array.isArray(childSchema)
        ) {
          continue;
        }
        issues.push(...this.jsonSchemaIssues(childSchema as Record<string, unknown>, record[key], `${path}.${key}`));
      }
      return issues;
    }

    if (type === "array") {
      if (!Array.isArray(value)) {
        issues.push(`${path} must be an array`);
        return issues;
      }
      if (typeof schema.minItems === "number" && value.length < schema.minItems) {
        issues.push(`${path} must contain at least ${schema.minItems} item(s)`);
      }
      if (typeof schema.maxItems === "number" && value.length > schema.maxItems) {
        issues.push(`${path} must contain at most ${schema.maxItems} item(s)`);
      }
      if (schema.items && typeof schema.items === "object" && !Array.isArray(schema.items)) {
        value.forEach((item, index) => {
          issues.push(...this.jsonSchemaIssues(schema.items as Record<string, unknown>, item, `${path}[${index}]`));
        });
      }
      return issues;
    }

    if (type === "string") {
      if (typeof value !== "string") {
        issues.push(`${path} must be a string`);
        return issues;
      }
      if (typeof schema.minLength === "number" && value.length < schema.minLength) {
        issues.push(`${path} must contain at least ${schema.minLength} character(s)`);
      }
      if (typeof schema.maxLength === "number" && value.length > schema.maxLength) {
        issues.push(`${path} must contain at most ${schema.maxLength} character(s)`);
      }
      if (typeof schema.pattern === "string") {
        try {
          if (!new RegExp(schema.pattern).test(value)) issues.push(`${path} must match ${schema.pattern}`);
        } catch {
          issues.push(`${path} uses an invalid schema pattern`);
        }
      }
      if (schema.format === "date") {
        const validDate = /^\d{4}-\d{2}-\d{2}$/.test(value)
          && !Number.isNaN(Date.parse(`${value}T00:00:00.000Z`))
          && new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) === value;
        if (!validDate) issues.push(`${path} must be a valid date`);
      } else if (schema.format === "date-time" && Number.isNaN(Date.parse(value))) {
        issues.push(`${path} must be a valid date-time`);
      } else if (schema.format === "uri") {
        try {
          new URL(value);
        } catch {
          issues.push(`${path} must be a valid URI`);
        }
      }
      return issues;
    }

    if (type === "number" || type === "integer") {
      if (typeof value !== "number" || !Number.isFinite(value) || (type === "integer" && !Number.isInteger(value))) {
        issues.push(`${path} must be ${type === "integer" ? "an integer" : "a finite number"}`);
        return issues;
      }
      if (typeof schema.minimum === "number" && value < schema.minimum) {
        issues.push(`${path} must be at least ${schema.minimum}`);
      }
      if (typeof schema.maximum === "number" && value > schema.maximum) {
        issues.push(`${path} must be at most ${schema.maximum}`);
      }
      return issues;
    }

    if (type === "boolean" && typeof value !== "boolean") issues.push(`${path} must be a boolean`);
    if (type === "null" && value !== null) issues.push(`${path} must be null`);
    return issues;
  }

  private jsonValuesEqual(left: unknown, right: unknown): boolean {
    if (Object.is(left, right)) return true;
    if (
      (Array.isArray(left) || (left && typeof left === "object"))
      && (Array.isArray(right) || (right && typeof right === "object"))
    ) {
      return JSON.stringify(left) === JSON.stringify(right);
    }
    return false;
  }

  private assertActionBudgetAvailable(
    task: Task,
    contract: RuntimeExecutionContract,
    semanticId: string,
    risk: CapabilityDefinition["risk"]
  ): void {
    const budgets = (contract as unknown as {
      budgets?: { maxCalls?: number; maxWriteCalls?: number };
    }).budgets;
    const ledger = this.db.get<RuntimeBudgetLedger>(ENTITY.budget, task.id)?.data;
    const calls = ledger?.actionCalls ?? 0;
    if (typeof budgets?.maxCalls === "number" && calls >= budgets.maxCalls) {
      throw new RuntimeError(409, "ActionCallBudgetExceeded", "Execution contract action-call budget is exhausted");
    }
    if (risk !== "read" && typeof budgets?.maxWriteCalls === "number") {
      const writes = this.db
        .list<Invocation>(ENTITY.invocation)
        .map((entity) => entity.data)
        .filter((invocation) => invocation.taskId === task.id && invocation.kind === "action").length;
      if (writes >= budgets.maxWriteCalls) {
        throw new RuntimeError(409, "WriteCallBudgetExceeded", "Execution contract write-call budget is exhausted");
      }
    }
    const lock = contract.capabilityLock.find((entry) => entry.semanticId === semanticId);
    if (typeof lock?.maxCalls === "number") {
      const used = this.db
        .list<Invocation>(ENTITY.invocation)
        .map((entity) => entity.data)
        .filter(
          (invocation) =>
            invocation.taskId === task.id &&
            invocation.kind !== "verification" &&
            this.semanticId(invocation.capabilityRef) === semanticId
        ).length;
      if (used >= lock.maxCalls) {
        throw new RuntimeError(409, "CapabilityCallBudgetExceeded", `${semanticId} call budget is exhausted`);
      }
    }
  }

  private assertPermitBudgetAvailable(task: Task, permit: ExecutionPermit): void {
    if (permit.kind === "verification") return;
    const contract = this.requireRuntimeContract(task);
    const definition = this.requireEntity<CapabilityDefinition>(
      "capability_definition",
      permit.capabilityDefinitionId,
      "CapabilityDefinitionNotFound"
    ).data;
    this.assertActionBudgetAvailable(task, contract, definition.semanticId, definition.risk);
  }

  private resolveReleaseBundle(releaseBundleId?: string, workflowId?: string): ReleaseBundle {
    let bundle: ReleaseBundle | undefined;
    if (releaseBundleId) {
      bundle = this.db.get<ReleaseBundle>("release_bundle", releaseBundleId)?.data;
    } else {
      bundle = this.db
        .list<ReleaseBundle>("release_bundle", { status: "active" })
        .map((entity) => entity.data)
        .find((candidate) => !workflowId || candidate.workflowPackageId === workflowId || candidate.projectId === workflowId);
    }
    if (!bundle) throw new RuntimeError(404, "ReleaseBundleNotFound", "No matching active release bundle was found");
    if (bundle.status !== "active") {
      throw new RuntimeError(409, "ReleaseBundleDisabled", "Release bundle is disabled");
    }
    return bundle;
  }

  private resolveLockedCapabilityRef(
    capabilityRef: string,
    capabilityLock: readonly RuntimeCapabilityLockEntry[],
    _verificationInternal = false
  ): CapabilityExecutionBinding {
    const [semanticId, requestedVersion] = capabilityRef.trim().split("@", 2);
    const resolved = this.resolveLockedCapability(semanticId ?? "", capabilityLock);
    if (requestedVersion && requestedVersion !== resolved.definition.version) {
      throw new RuntimeError(
        409,
        "CapabilityVersionMismatch",
        `Contract locks ${semanticId}@${resolved.definition.version}, not ${requestedVersion}`
      );
    }
    return resolved;
  }

  private resolveLockedCapability(
    semanticId: string,
    capabilityLock: readonly RuntimeCapabilityLockEntry[]
  ): CapabilityExecutionBinding {
    const locked = capabilityLock.find((entry) => entry.semanticId === semanticId);
    if (!locked) {
      throw new RuntimeError(403, "CapabilityNotAllowed", `${semanticId} is not in the active execution contract`);
    }
    const definition = this.requireEntity<CapabilityDefinition>(
      "capability_definition",
      locked.definitionId,
      "CapabilityDefinitionNotFound"
    ).data;
    const capabilityPackage = this.requireEntity<CapabilityPackage>(
      "capability_package",
      locked.packageId,
      "CapabilityPackageNotFound"
    ).data;
    const release = this.requireEntity<CapabilityRelease>(
      "capability_release",
      locked.releaseId,
      "CapabilityReleaseNotFound"
    ).data;
    if (
      definition.semanticId !== semanticId ||
      (locked.version !== undefined && definition.version !== locked.version) ||
      (locked.risk !== undefined && definition.risk !== locked.risk) ||
      definition.contractHash !== locked.contractHash ||
      definition.contractHash !== this.definitionContractHash(definition) ||
      definition.status !== "published" ||
      capabilityPackage.packageDigest !== locked.packageDigest ||
      capabilityPackage.packageDigest !== capabilityPackageDigest(capabilityPackage) ||
      capabilityPackage.definitionId !== definition.id ||
      capabilityPackage.status !== "published" ||
      release.definitionId !== definition.id ||
      release.packageId !== capabilityPackage.id ||
      release.status !== "active"
    ) {
      throw new RuntimeError(409, "CapabilityLockInvalid", `Capability lock for ${semanticId} is no longer executable`);
    }
    return capabilityExecutionBinding(definition, capabilityPackage, release);
  }

  private planConnection(
    capability: CapabilityExecutionBinding,
    task: Task,
    capabilityInput: Record<string, unknown>,
    requestedTargetAccountRef?: string
  ): ConnectionBinding {
    const planned = this.connectionResolver.plan({
      capability,
      taskId: task.id,
      taskInput: task.input,
      capabilityInput,
      ...(requestedTargetAccountRef ? { requestedTargetAccountRef } : {})
    });
    assertConnectionBinding(planned, capability);
    // Select only the safe metadata fields. A buggy resolver cannot smuggle an
    // extra credential property into a snapshot through object spreading.
    return {
      connectionRef: planned.connectionRef,
      targetAccountRef: planned.targetAccountRef,
      scopes: [...new Set(planned.scopes)].sort()
    };
  }

  private connectionBindingFromPermit(permit: ExecutionPermit): ConnectionBinding {
    return {
      connectionRef: permit.connectionRef,
      targetAccountRef: permit.targetAccountRef,
      scopes: [...permit.requiredScopes]
    };
  }

  private assertResolvedConnectionHandle(
    handle: OpaqueConnectionHandle,
    expected: ConnectionBinding,
    capability: CapabilityExecutionBinding
  ): void {
    assertConnectionBinding(handle, capability);
    const expectedScopes = [...new Set(expected.scopes)].sort();
    const actualScopes = [...new Set(handle.scopes)].sort();
    if (
      handle.connectionRef !== expected.connectionRef ||
      handle.targetAccountRef !== expected.targetAccountRef ||
      expectedScopes.length !== actualScopes.length ||
      expectedScopes.some((scope, index) => scope !== actualScopes[index])
    ) {
      throw new RuntimeError(
        409,
        "ResolvedConnectionBindingMismatch",
        "Resolved connection handle does not match the permit-bound connection"
      );
    }
  }

  private assertSameConnectionBinding(
    actual: ConnectionBinding,
    expected: ConnectionBinding,
    message: string
  ): void {
    const actualScopes = [...new Set(actual.scopes)].sort();
    const expectedScopes = [...new Set(expected.scopes)].sort();
    if (
      actual.connectionRef !== expected.connectionRef ||
      actual.targetAccountRef !== expected.targetAccountRef ||
      actualScopes.length !== expectedScopes.length ||
      actualScopes.some((scope, index) => scope !== expectedScopes[index])
    ) {
      throw new RuntimeError(409, "VerificationConnectionUnavailable", message);
    }
  }

  private resolveNodeInput(task: Task, node: WorkflowNode): Record<string, unknown> {
    const dependencyOutput = node.dependsOn
      .map((dependency) => this.nodeOutputs(task)[dependency])
      .find((output) => output && typeof output === "object") as Record<string, unknown> | undefined;
    const resolved: Record<string, unknown> = { ...(dependencyOutput ?? {}) };
    for (const [key, binding] of Object.entries(node.inputBindings ?? {})) {
      const value = this.resolveBinding(task, binding);
      if (value !== undefined) resolved[key] = value;
    }
    for (const key of ["title", "start", "end", "location", "notes"] as const) {
      if (resolved[key] === undefined && task.input[key] !== undefined) resolved[key] = task.input[key];
    }
    if (task.input.simulateUnknownAfterCreate === true) resolved.simulateUnknownAfterCreate = true;
    return resolved;
  }

  private resolveBinding(task: Task, rawBinding: string): unknown {
    let binding = rawBinding.trim().replace(/^\{\{\s*/, "").replace(/\s*\}\}$/, "");
    if (binding.startsWith("/")) binding = binding.slice(1).replaceAll("/", ".");
    binding = binding.replace(/^\$\.?/, "");
    const roots: Record<string, unknown> = {
      input: task.input,
      task: { input: task.input, context: task.context },
      context: task.context,
      nodes: Object.fromEntries(
        Object.entries(this.nodeOutputs(task)).map(([id, output]) => [id, { output }])
      )
    };
    if (!binding.includes(".")) return task.input[binding] ?? roots[binding];
    return binding.split(".").reduce<unknown>((value, part) => {
      if (!value || typeof value !== "object") return undefined;
      return (value as Record<string, unknown>)[part];
    }, roots);
  }

  private buildCalendarEvent(input: Record<string, unknown>): Record<string, unknown> {
    if (this.isDirectCalendarInput(input)) {
      return {
        title: input.title,
        start: input.start,
        end: input.end,
        ...(this.nonEmptyString(input.location) ? { location: input.location } : {}),
        ...(this.nonEmptyString(input.notes) ? { notes: input.notes } : {})
      };
    }

    const destination = this.nonEmptyString(input.destination) ? input.destination : "your destination";
    const startDate = this.nonEmptyString(input.startDate) ? input.startDate : undefined;
    const endDate = this.nonEmptyString(input.endDate) ? input.endDate : startDate;
    if (!startDate || !endDate) {
      throw new RuntimeError(
        400,
        "MissingTaskInput",
        "Trip input requires destination, startDate, and endDate, or explicit calendar title/start/end"
      );
    }
    const start = this.dateAtUtcHour(startDate, 9);
    let end = this.dateAtUtcHour(endDate, 10);
    if (Date.parse(end) <= Date.parse(start)) end = new Date(Date.parse(start) + 60 * 60_000).toISOString();
    const interests = Array.isArray(input.interests)
      ? input.interests.filter((item): item is string => typeof item === "string")
      : [];
    const notes = [
      input.budget !== undefined ? `Budget: ${String(input.budget)}` : undefined,
      interests.length ? `Interests: ${interests.join(", ")}` : undefined,
      this.nonEmptyString(input.timezone) ? `Timezone: ${input.timezone}` : undefined
    ]
      .filter((item): item is string => Boolean(item))
      .join("; ");
    return {
      title: `Trip to ${destination}`,
      start,
      end,
      location: destination,
      ...(notes ? { notes } : {})
    };
  }

  private isDirectCalendarInput(input: Record<string, unknown>): boolean {
    return this.nonEmptyString(input.title) && this.nonEmptyString(input.start) && this.nonEmptyString(input.end);
  }

  private buildTripRouteQuery(input: Record<string, unknown>): Record<string, unknown> {
    const destination = this.nonEmptyString(input.destination) ? input.destination : "Trip center";
    const origin = this.nonEmptyString(input.arrivalOrigin)
      ? input.arrivalOrigin
      : `${destination} airport or main station`;
    const mode = this.nonEmptyString(input.mobilityMode) ? input.mobilityMode : "transit";
    return { origin, destination, mode };
  }

  private composeTripCalendarEvent(task: Task): Record<string, unknown> {
    const event = this.buildCalendarEvent(task.input);
    const outputs = this.nodeOutputs(task);
    const forecast = this.asRecord(outputs["read-weather"]);
    const places = this.asRecord(outputs["find-places"]);
    const route = this.asRecord(outputs["estimate-route"]);
    const days = Array.isArray(forecast.days) ? forecast.days : [];
    const candidates = Array.isArray(places.items) ? places.items : [];
    const weatherSummary = days.length
      ? days.slice(0, 3).map((day) => {
          const value = this.asRecord(day);
          return `${String(value.date ?? "Trip day")}: ${String(value.conditions ?? "forecast available")}`;
        }).join(", ")
      : undefined;
    const placeSummary = candidates.length
      ? candidates.slice(0, 4).map((place) => String(this.asRecord(place).name ?? "Place")).join(", ")
      : undefined;
    const routeSummary = typeof route.durationMinutes === "number"
      ? `${String(route.mode ?? "transit")}, ${String(route.durationMinutes)} min from ${String(route.origin ?? "arrival point")}`
      : undefined;
    const composedNotes = [
      this.nonEmptyString(event.notes) ? event.notes : undefined,
      weatherSummary ? `Weather: ${weatherSummary}` : undefined,
      placeSummary ? `Candidates: ${placeSummary}` : undefined,
      routeSummary ? `Arrival route: ${routeSummary}` : undefined,
      "Prepared from permit-bound Trip demo reads; confirm the exact calendar effect before execution."
    ].filter((item): item is string => Boolean(item)).join("; ");
    return { ...event, notes: composedNotes };
  }

  private buildGithubQuery(input: Record<string, unknown>): Record<string, unknown> {
    const topic = this.nonEmptyString(input.topic) ? input.topic.trim() : "AI agents";
    const lookbackDays = typeof input.lookbackDays === "number"
      ? Math.max(1, Math.min(365, Math.round(input.lookbackDays)))
      : 30;
    const cutoff = new Date(this.now().getTime() - lookbackDays * 86_400_000).toISOString().slice(0, 10);
    const language = this.nonEmptyString(input.language) ? ` language:${input.language.trim().replaceAll(" ", "-")}` : "";
    const limit = typeof input.limit === "number" ? Math.max(1, Math.min(10, Math.round(input.limit))) : 5;
    return {
      q: `${topic} in:name,description pushed:>=${cutoff} stars:>100${language}`,
      sort: "stars",
      order: "desc",
      per_page: limit
    };
  }

  private hasGithubSearchResults(task: Task): boolean {
    const search = this.asRecord(this.nodeOutputs(task)["search-repositories"]);
    return Array.isArray(search.items) && search.items.length > 0;
  }

  private selectTopGithubRepository(task: Task): Record<string, unknown> {
    const search = this.asRecord(this.nodeOutputs(task)["search-repositories"]);
    const items = Array.isArray(search.items) ? search.items : [];
    if (items.length === 0) {
      throw new RuntimeError(
        409,
        "GithubSearchResultEmpty",
        "Repository detail selection cannot run without a GitHub search result"
      );
    }
    const top = this.asRecord(items[0]);
    const fullName = this.nonEmptyString(top.full_name) ? top.full_name : "";
    const [owner, repo] = fullName.split("/", 2);
    if (!owner || !repo) throw new RuntimeError(409, "GithubSearchResultInvalid", "The top repository has no owner/name binding");
    return { owner, repo };
  }

  private analyzeGithubRepositories(task: Task): Record<string, unknown> {
    const outputs = this.nodeOutputs(task);
    const search = this.asRecord(outputs["search-repositories"]);
    const query = this.asRecord(outputs["build-query"]);
    const topDetails = this.asRecord(outputs["get-top-repository"]);
    const items = Array.isArray(search.items) ? search.items.map((item) => this.asRecord(item)) : [];
    const scoredRepositories: Array<Record<string, unknown>> = items.map((repository) => {
      const stars = typeof repository.stargazers_count === "number" ? repository.stargazers_count : 0;
      const forks = typeof repository.forks_count === "number" ? repository.forks_count : 0;
      const updatedAt = this.nonEmptyString(repository.updated_at) ? repository.updated_at : undefined;
      const ageDays = updatedAt
        ? Math.max(0, Math.floor((this.now().getTime() - Date.parse(updatedAt)) / 86_400_000))
        : 365;
      const adoptionScore = Math.min(55, Math.round(Math.log10(Math.max(10, stars)) * 12));
      const activityScore = Math.max(0, 30 - Math.min(30, ageDays));
      const forkScore = Math.min(15, Math.round(Math.log10(Math.max(10, forks)) * 4));
      const score = Math.min(100, adoptionScore + activityScore + forkScore);
      const signals = [
        stars >= 50_000 ? "large community" : "growing adoption",
        ageDays <= 7 ? "recently active" : "maintained",
        forks >= 5_000 ? "strong contributor interest" : "focused contributor base"
      ];
      return {
        fullName: repository.full_name,
        description: repository.description,
        htmlUrl: repository.html_url,
        stars,
        forks,
        openIssues: repository.open_issues_count,
        language: repository.language,
        topics: repository.topics,
        updatedAt,
        score,
        signals,
        analysis: `${String(repository.full_name ?? "This project")} stands out for ${signals.join(", ")}. Treat popularity as a discovery signal, not a quality guarantee.`
      };
    });
    scoredRepositories.sort((left, right) => {
      const scoreDelta = Number(right.score ?? 0) - Number(left.score ?? 0);
      if (scoreDelta !== 0) return scoreDelta;
      const starDelta = Number(right.stars ?? 0) - Number(left.stars ?? 0);
      if (starDelta !== 0) return starDelta;
      return String(left.fullName ?? "").localeCompare(String(right.fullName ?? ""));
    });
    const repositories: Array<Record<string, unknown>> = scoredRepositories.map((repository, index) => {
      const matchesDetail =
        this.nonEmptyString(topDetails.full_name)
        && topDetails.full_name === repository.fullName;
      return {
        ...repository,
        rank: index + 1,
        ...(matchesDetail
          ? {
              defaultBranch: topDetails.default_branch,
              license: this.asRecord(topDetails.license).name,
              subscribers: topDetails.subscribers_count
            }
          : {})
      };
    });
    const languages = repositories
      .map((repository) => repository.language)
      .filter((language): language is string => typeof language === "string" && Boolean(language));
    const dominantLanguage = languages.sort((left, right) =>
      languages.filter((value) => value === right).length - languages.filter((value) => value === left).length
    )[0];
    return {
      query: query.q,
      repositories,
      summary: repositories.length
        ? `Found ${repositories.length} relevant repositories${dominantLanguage ? `; ${dominantLanguage} is the strongest language signal in this result set` : ""}. Rankings combine adoption, recent activity, and contributor interest.`
        : "No repository in the bounded demo snapshot matched this query.",
      analysis: "Morph converted the open-ended request into a fixed query, bounded public reads, and a deterministic scoring pass.",
      snapshot: {
        kind: "deterministic_demo",
        label: "Morph GitHub discovery demo snapshot",
        capturedAt: "2026-07-21T00:00:00.000Z",
        liveApiContract: "GET /search/repositories and GET /repos/{owner}/{repo}"
      }
    };
  }

  private validateCalendarInput(input: Record<string, unknown>): void {
    if (!this.nonEmptyString(input.title) || !this.nonEmptyString(input.start) || !this.nonEmptyString(input.end)) {
      throw new RuntimeError(400, "InvalidCalendarEvent", "Calendar capability input is incomplete");
    }
    const start = Date.parse(input.start);
    const end = Date.parse(input.end);
    if (Number.isNaN(start) || Number.isNaN(end)) {
      throw new RuntimeError(400, "InvalidCalendarEvent", "Calendar start and end must be valid dates");
    }
    if (end <= start) {
      throw new RuntimeError(400, "InvalidCalendarEvent", "Calendar event end must be after start");
    }
  }

  private validateWorkflowInput(schema: Record<string, unknown>, input: Record<string, unknown>): void {
    if (this.nonEmptyString(input.title) && this.nonEmptyString(input.start) && this.nonEmptyString(input.end)) {
      this.validateCalendarInput(input);
      return;
    }
    const issues = this.jsonSchemaIssues(schema, input, "input");
    if (
      this.nonEmptyString(input.startDate) &&
      this.nonEmptyString(input.endDate) &&
      !Number.isNaN(Date.parse(input.startDate)) &&
      !Number.isNaN(Date.parse(input.endDate)) &&
      Date.parse(input.endDate) < Date.parse(input.startDate)
    ) {
      issues.push("endDate must not be before startDate");
    }
    if (issues.length) {
      throw new RuntimeError(400, "TaskInputInvalid", "Task input does not satisfy the Workflow contract", {
        issues
      });
    }
  }

  private permitInput(permit: ExecutionPermit): Record<string, unknown> {
    if (permit.kind === "action" || permit.kind === "read") {
      const action = this.requireEntity<ActionIntent>(
        ENTITY.actionIntent,
        permit.actionIntentId,
        "ActionIntentNotFound"
      ).data;
      this.assertActionIntentIntegrity(action);
      return action.canonicalInput;
    }
    const intent = this.requireEntity<VerificationIntent>(
      ENTITY.verificationIntent,
      permit.verificationIntentId,
      "VerificationIntentNotFound"
    ).data;
    const { intentHash, ...intentBase } = intent;
    if (intentHash !== sha256(intentBase)) {
      throw new RuntimeError(409, "VerificationIntentIntegrityInvalid", "Verification intent no longer matches its hash");
    }
    return intent.canonicalInput;
  }

  private signPermit(permit: Omit<ExecutionPermit, "signature">): string {
    return signHmac(this.permitSigningPayload(permit), this.permitSecret);
  }

  private assertPermitSignature(permit: ExecutionPermit): void {
    const expected = signHmac(this.permitSigningPayload(permit), this.permitSecret);
    const actualBuffer = Buffer.from(permit.signature);
    const expectedBuffer = Buffer.from(expected);
    if (actualBuffer.length !== expectedBuffer.length || !timingSafeEqual(actualBuffer, expectedBuffer)) {
      throw new RuntimeError(401, "PermitSignatureInvalid", "Execution permit signature is invalid");
    }
    if (Date.parse(permit.expiresAt) <= this.now().getTime()) {
      throw new RuntimeError(409, "PermitExpired", "Execution permit has expired");
    }
  }

  private assertPermitCapabilityBinding(permit: ExecutionPermit): CapabilityExecutionBinding {
    const definition = this.requireEntity<CapabilityDefinition>(
      "capability_definition",
      permit.capabilityDefinitionId,
      "CapabilityDefinitionNotFound"
    ).data;
    const release = this.requireEntity<CapabilityRelease>(
      "capability_release",
      permit.releaseId,
      "ReleaseNotFound"
    ).data;
    const capabilityPackage = this.requireEntity<CapabilityPackage>(
      "capability_package",
      release.packageId,
      "CapabilityPackageNotFound"
    ).data;
    if (
      release.status !== "active" ||
      release.definitionId !== definition.id ||
      definition.status !== "published" ||
      definition.version !== permit.capabilityDefinitionVersion ||
      definition.contractHash !== this.definitionContractHash(definition) ||
      capabilityPackage.definitionId !== definition.id ||
      capabilityPackage.status !== "published" ||
      capabilityPackage.packageDigest !== permit.packageDigest ||
      capabilityPackage.packageDigest !== capabilityPackageDigest(capabilityPackage) ||
      capabilityPackage.implementation.id !== permit.implementationId ||
      capabilityPackage.version !== permit.implementationVersion
    ) {
      throw new RuntimeError(409, "PermitCapabilityBindingInvalid", "Permit capability binding is no longer executable");
    }
    return capabilityExecutionBinding(definition, capabilityPackage, release);
  }

  private permitSigningPayload(permit: Omit<ExecutionPermit, "signature"> | ExecutionPermit): Record<string, unknown> {
    const { signature: _signature, status: _status, ...immutable } = permit as ExecutionPermit;
    return immutable;
  }

  private requirePresenceChallenge(
    task: Task,
    approval: ApprovalRequest,
    snapshot: ResolvedActionSnapshot,
    userPresenceToken: string
  ): ApprovalPresenceChallenge {
    if (!this.nonEmptyString(userPresenceToken)) {
      throw new RuntimeError(403, "UserPresenceRequired", "A fresh trusted user-presence challenge is required");
    }
    const separator = userPresenceToken.indexOf(".");
    const challengeId = separator > 0 ? userPresenceToken.slice(0, separator) : "";
    const challenge = challengeId
      ? this.db.get<ApprovalPresenceChallenge>(ENTITY.presenceChallenge, challengeId)?.data
      : undefined;
    if (!challenge || challenge.status !== "issued") {
      throw new RuntimeError(403, "UserPresenceRequired", "A fresh trusted user-presence challenge is required");
    }
    if (Date.parse(challenge.expiresAt) <= this.now().getTime()) {
      this.db.put(
        ENTITY.presenceChallenge,
        challenge.id,
        { ...challenge, status: "invalidated" },
        { status: "invalidated" }
      );
      throw new RuntimeError(403, "UserPresenceExpired", "The trusted user-presence challenge has expired");
    }
    const { tokenHash: _tokenHash, status: _status, ...challengeBase } = challenge;
    const expectedToken = `${challenge.id}.${signHmac(challengeBase, this.permitSecret)}`;
    const actualBuffer = Buffer.from(userPresenceToken);
    const expectedBuffer = Buffer.from(expectedToken);
    const tokenMatches =
      actualBuffer.length === expectedBuffer.length && timingSafeEqual(actualBuffer, expectedBuffer);
    if (
      !tokenMatches ||
      challenge.tokenHash !== sha256(userPresenceToken) ||
      challenge.taskId !== task.id ||
      challenge.approvalId !== approval.id ||
      challenge.snapshotId !== snapshot.id ||
      challenge.snapshotHash !== snapshot.snapshotHash ||
      challenge.previewHash !== snapshot.previewHash
    ) {
      throw new RuntimeError(403, "UserPresenceBindingMismatch", "User presence is not bound to this exact approval");
    }
    return challenge;
  }

  private assertApprovalBindings(
    approval: ApprovalRequest,
    snapshot: ResolvedActionSnapshot,
    decision: ApprovalDecisionInput
  ): void {
    if (
      approval.previewHash !== sha256(approval.preview) ||
      snapshot.previewHash !== sha256(snapshot.effectPreview) ||
      approval.snapshotHash !== snapshot.snapshotHash ||
      approval.previewHash !== snapshot.previewHash ||
      decision.snapshotId !== snapshot.id ||
      decision.snapshotHash !== snapshot.snapshotHash ||
      decision.previewHash !== snapshot.previewHash
    ) {
      throw new RuntimeError(409, "ApprovalBindingMismatch", "Approval does not match its immutable effect snapshot");
    }
  }

  private assertActionIntentIntegrity(action: ActionIntent): void {
    const { actionHash, status: _status, ...actionBase } = action;
    if (actionHash !== sha256(actionBase)) {
      throw new RuntimeError(409, "ActionIntentIntegrityInvalid", "Action intent no longer matches its hash");
    }
  }

  private assertActiveContract(task: Task, contractId: string, revision: number, contractHash: string): void {
    if (
      task.contractId !== contractId ||
      task.contractRevision !== revision ||
      task.contractHash !== contractHash
    ) {
      throw new RuntimeError(409, "ContractRevisionStale", "Execution artifact belongs to a stale contract revision");
    }
    const contract = this.requireRuntimeContract(task);
    if (contract.status !== "active" || contract.contractHash !== contractHash) {
      throw new RuntimeError(409, "ContractRevisionStale", "Execution contract is not active");
    }
  }

  private assertVerificationPathAvailable(
    task: Task,
    snapshot: ResolvedActionSnapshot
  ): CapabilityExecutionBinding {
    const plan = this.requireEntity<VerificationPlanSnapshot>(
      ENTITY.verificationPlan,
      snapshot.verificationPlanRef,
      "VerificationPlanNotFound"
    ).data;
    const { planHash, ...planBase } = plan;
    if (planHash !== sha256(planBase) || snapshot.verificationPlanHash !== planHash) {
      throw new RuntimeError(409, "VerificationPlanIntegrityInvalid", "Verification plan no longer matches its hash");
    }
    const contract = this.requireRuntimeContract(task);
    const action = this.requireEntity<ActionIntent>(
      ENTITY.actionIntent,
      snapshot.actionIntentId,
      "ActionIntentNotFound"
    ).data;
    this.assertActionIntentIntegrity(action);
    const resolvedWrite = this.resolveLockedCapabilityRef(plan.writeCapabilityRef, contract.capabilityLock, true);
    if (
      resolvedWrite.definition.id !== snapshot.capabilityDefinitionId ||
      resolvedWrite.definition.version !== snapshot.capabilityDefinitionVersion ||
      resolvedWrite.package.packageDigest !== snapshot.packageDigest ||
      resolvedWrite.package.implementation.id !== snapshot.implementationId ||
      resolvedWrite.package.version !== snapshot.implementationVersion ||
      resolvedWrite.release.id !== snapshot.releaseId
    ) {
      throw new RuntimeError(
        409,
        "VerificationWriteLockInvalid",
        "The exact write capability approved for this action is unavailable"
      );
    }
    const resolved = this.resolveLockedCapabilityRef(plan.readCapabilityRef, contract.capabilityLock, true);
    if (
      resolved.definition.risk !== "read" ||
      resolved.definition.id !== plan.readCapabilityDefinitionId ||
      resolved.definition.contractHash !== plan.readCapabilityContractHash ||
      resolved.package.id !== plan.readCapabilityPackageId ||
      resolved.package.packageDigest !== plan.readCapabilityPackageDigest ||
      resolved.release.id !== plan.readCapabilityReleaseId
    ) {
      throw new RuntimeError(
        409,
        "VerificationLockInvalid",
        "The exact readback capability approved for this action is unavailable"
      );
    }
    const writeAdapter = this.providerAdapters.resolve(resolvedWrite);
    this.providerAdapters.resolve(resolved);
    const writeConnection: ConnectionBinding = {
      connectionRef: snapshot.connectionRef,
      targetAccountRef: snapshot.targetAccountRef,
      scopes: [...snapshot.requiredScopes]
    };
    assertConnectionBinding(writeConnection, resolvedWrite);
    const replannedWrite = this.planConnection(
      resolvedWrite,
      task,
      action.canonicalInput,
      writeConnection.targetAccountRef
    );
    this.assertSameConnectionBinding(
      replannedWrite,
      writeConnection,
      "The exact write connection approved for this action is unavailable"
    );
    const boundConnection: ConnectionBinding = {
      connectionRef: plan.readConnectionRef,
      targetAccountRef: plan.readTargetAccountRef,
      scopes: [...plan.readRequiredScopes]
    };
    assertConnectionBinding(boundConnection, resolved);
    const replanned = this.planConnection(
      resolved,
      task,
      {},
      boundConnection.targetAccountRef
    );
    this.assertSameConnectionBinding(
      replanned,
      boundConnection,
      "The exact readback connection approved for this action is unavailable"
    );
    const assertion = writeAdapter.verificationAssertion({
      writeCapability: resolvedWrite,
      readCapability: resolved,
      approvedInput: action.canonicalInput,
      writeConnection,
      readConnection: boundConnection
    });
    if (assertion !== plan.assertion) {
      throw new RuntimeError(
        409,
        "VerificationAssertionUnavailable",
        "The provider adapter no longer supports the approved verification assertion"
      );
    }
    return resolved;
  }

  private requireSnapshot<T extends ResolvedInvocationSnapshot>(id: string, kind: T["kind"]): T {
    const snapshot = this.requireEntity<ResolvedInvocationSnapshot>(
      ENTITY.resolvedSnapshot,
      id,
      "ResolvedSnapshotNotFound"
    ).data;
    if (snapshot.kind !== kind) {
      throw new RuntimeError(409, "ResolvedSnapshotKindMismatch", `Expected ${kind} snapshot`);
    }
    if (snapshot.snapshotHash !== this.hashResolvedSnapshot(snapshot)) {
      throw new RuntimeError(409, "ResolvedSnapshotIntegrityInvalid", "Resolved snapshot content no longer matches its hash");
    }
    return snapshot as T;
  }

  private hashResolvedSnapshot(snapshot: unknown): string {
    const record = snapshot as Record<string, unknown>;
    const { snapshotHash: _snapshotHash, status: _status, ...immutable } = record;
    return sha256(immutable);
  }

  private requireTask(taskId: string): Task {
    return this.requireEntity<Task>(ENTITY.task, taskId, "TaskNotFound").data;
  }

  private requireRuntimeContract(task: Task): RuntimeExecutionContract {
    const contract = this.requireEntity<RuntimeExecutionContract>(
      ENTITY.contract,
      task.contractId,
      "ExecutionContractNotFound"
    ).data;
    if (contract.revision !== task.contractRevision || contract.contractHash !== task.contractHash) {
      throw new RuntimeError(409, "ContractRevisionMismatch", "Task and execution contract do not match");
    }
    this.assertContractIntegrity(contract);
    return contract;
  }

  private requireWorkflowContract(task: Task): ExecutionContract {
    return this.asWorkflowContract(this.requireRuntimeContract(task));
  }

  private asWorkflowContract(contract: RuntimeExecutionContract): ExecutionContract {
    if (
      contract.mode !== "workflow" ||
      !Array.isArray((contract as Partial<ExecutionContract>).nodes) ||
      typeof (contract as Partial<ExecutionContract>).workflowPackageId !== "string"
    ) {
      throw new RuntimeError(409, "WorkflowContractRequired", "This operation requires a Workflow execution contract");
    }
    return contract as ExecutionContract;
  }

  private assertContractIntegrity(contract: RuntimeExecutionContract): void {
    const { contractHash, ...contractBase } = contract;
    if (contractHash !== sha256(contractBase)) {
      throw new RuntimeError(409, "ExecutionContractIntegrityInvalid", "Execution contract no longer matches its hash");
    }
  }

  private assertWorkflowPackageIntegrity(workflow: WorkflowPackage): void {
    const { packageHash, ...workflowBase } = workflow;
    if (packageHash !== sha256(workflowBase)) {
      throw new RuntimeError(409, "WorkflowPackageIntegrityInvalid", "Workflow package no longer matches its hash");
    }
  }

  private assertReleaseBundleIntegrity(bundle: ReleaseBundle): void {
    const { releaseHash, ...bundleBase } = bundle;
    if (releaseHash !== sha256(bundleBase)) {
      throw new RuntimeError(409, "ReleaseBundleIntegrityInvalid", "Release bundle no longer matches its hash");
    }
  }

  private definitionContractHash(definition: CapabilityDefinition): string {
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

  private requireEntity<T>(kind: string, id: string, code: string) {
    const entity = this.db.get<T>(kind, id);
    if (!entity) throw new RuntimeError(404, code, `${kind} ${id} was not found`);
    return entity;
  }

  private updateTask(task: Task, updates: Partial<Task>): Task {
    const next = this.withTaskUpdate(task, updates);
    this.db.put(ENTITY.task, next.id, next, { status: next.controllerStatus });
    return next;
  }

  private withTaskUpdate(task: Task, updates: Partial<Task>): Task {
    const next: Task = { ...task, ...updates, updatedAt: this.nowIso() };
    if (updates.currentNodeId === undefined && Object.prototype.hasOwnProperty.call(updates, "currentNodeId")) {
      delete next.currentNodeId;
    }
    return next;
  }

  private setNodeResult(
    task: Task,
    node: WorkflowNode,
    status: WorkflowNodeRun["status"],
    output?: unknown,
    actionIntentId?: string,
    invocationId?: string
  ): Task {
    const run = this.makeNodeRun(task, node, status, undefined, output, actionIntentId, invocationId);
    const next = this.withNodeContext(task, node.id, status, output);
    this.db.transaction(() => {
      this.db.put(ENTITY.nodeRun, run.id, run, { status: run.status });
      this.db.put(ENTITY.task, next.id, next, { status: next.controllerStatus });
    });
    return next;
  }

  private makeNodeRun(
    task: Task,
    node: WorkflowNode,
    status: WorkflowNodeRun["status"],
    input?: Record<string, unknown>,
    output?: unknown,
    actionIntentId?: string,
    invocationId?: string
  ): WorkflowNodeRun {
    return {
      id: `${task.id}:${node.id}`,
      taskId: task.id,
      contractId: task.contractId,
      contractRevision: task.contractRevision,
      nodeId: node.id,
      nodeKind: node.kind,
      status,
      ...(input ? { input } : {}),
      ...(output !== undefined ? { output } : {}),
      ...(actionIntentId ? { actionIntentId } : {}),
      ...(invocationId ? { invocationId } : {}),
      updatedAt: this.nowIso()
    };
  }

  private withNodeContext(task: Task, nodeId: string, status: string, output?: unknown): Task {
    const states = { ...this.nodeStates(task), [nodeId]: status };
    const outputs = {
      ...this.nodeOutputs(task),
      ...(output !== undefined ? { [nodeId]: output } : {})
    };
    return {
      ...task,
      context: { ...task.context, nodeStates: states, nodeOutputs: outputs },
      currentNodeId: nodeId,
      updatedAt: this.nowIso()
    };
  }

  private nodeStates(task: Task): Record<string, string> {
    return this.asRecord(task.context.nodeStates) as Record<string, string>;
  }

  private nodeOutputs(task: Task): Record<string, unknown> {
    return this.asRecord(task.context.nodeOutputs);
  }

  private nodeStatus(task: Task, nodeId: string): string {
    return this.nodeStates(task)[nodeId] ?? "pending";
  }

  private isNodeComplete(task: Task, nodeId: string): boolean {
    return ["succeeded", "verified", "skipped"].includes(this.nodeStatus(task, nodeId));
  }

  private invocationIdsForPermit(permitId: string): string[] {
    return this.db
      .list<Invocation>(ENTITY.invocation)
      .map((entity) => entity.data)
      .filter((invocation) => invocation.permitId === permitId)
      .map((invocation) => invocation.id);
  }

  private toTaskEvent(taskId: string, event: StoredEvent): TaskEvent {
    return {
      id: event.id,
      taskId,
      sequence: event.sequence,
      type: event.type,
      payload: event.payload,
      createdAt: event.createdAt
    };
  }

  private emit(taskId: string, type: string, payload: unknown): void {
    this.db.appendEvent(taskId, type, payload);
  }

  private asRecord(value: unknown): Record<string, unknown> {
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  }

  private semanticId(capabilityRef: string): string {
    const at = capabilityRef.lastIndexOf("@");
    return at > 0 ? capabilityRef.slice(0, at) : capabilityRef;
  }

  private nonEmptyString(value: unknown): value is string {
    return typeof value === "string" && value.trim().length > 0;
  }

  private dateAtUtcHour(date: string, hour: number): string {
    const value = /^\d{4}-\d{2}-\d{2}$/.test(date) ? `${date}T${String(hour).padStart(2, "0")}:00:00.000Z` : date;
    const parsed = Date.parse(value);
    if (Number.isNaN(parsed)) throw new RuntimeError(400, "InvalidTripDate", `${date} is not a valid date`);
    return new Date(parsed).toISOString();
  }

  private nowIso(): string {
    return this.now().toISOString();
  }

  private errorCode(error: unknown): string {
    return error instanceof RuntimeError ? error.code : error instanceof Error ? error.name : "RuntimeFailure";
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : "Unknown runtime failure";
  }

  private isPermitControlError(code: string): boolean {
    return [
      "PermitNotFound",
      "PermitAlreadyUsed",
      "PermitSignatureInvalid",
      "PermitExpired",
      "PermitSnapshotMismatch",
      "PermitInputMismatch",
      "ContractRevisionStale",
      "CapabilityReleaseUnavailable"
    ].includes(code);
  }
}

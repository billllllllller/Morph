import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApprovalRequest, Task, WorkflowPackage } from "../src/shared/contracts.js";
import { bootstrapMorphDemo } from "../src/core/demo/bootstrap.js";
import { createId } from "../src/core/lib/ids.js";
import { MorphDatabase } from "../src/core/storage/database.js";
import {
  RuntimeError,
  TaskService,
  type ActionIntent,
  type ExecutionPermit,
  type Invocation,
  type RuntimeCapabilityLockEntry
} from "../src/core/runtime/index.js";
import {
  createAgentExecutionContract,
  type AgentCapabilityLock,
  type AgentExecutionContract
} from "../src/core/agent/contracts.js";

describe("shared Runtime Action Authority", () => {
  let db: MorphDatabase;
  let service: TaskService;
  let workflow: WorkflowPackage;

  beforeEach(() => {
    db = new MorphDatabase(":memory:");
    bootstrapMorphDemo(db);
    service = new TaskService(db);
    workflow = db.list<WorkflowPackage>("workflow_package")[0]!.data;
  });

  afterEach(() => db.close());

  it("executes an Agent read only through a single-use signed Permit without approval", () => {
    const event = service.calendar.createEvent(
      {
        calendarId: "demo-calendar:primary",
        title: "Seeded read",
        start: "2026-09-01T09:00:00.000Z",
        end: "2026-09-01T10:00:00.000Z"
      },
      "seed-read"
    );
    const { task } = registerAgentTask({
      exposures: { "calendar.create_event": "agent", "calendar.get_event": "agent" }
    });

    const result = service.submitAction({
      taskId: task.id,
      source: { kind: "agent_decision", decisionId: "decision-read-1" },
      capabilityRef: "calendar.get_event@1.0.0",
      canonicalInput: { eventId: event.id },
      rationaleSummary: "Read the event before proposing another action",
      idempotencyKey: "agent-read-1",
      completionPolicy: "return_control"
    });

    expect(result.kind).toBe("read_completed");
    if (result.kind !== "read_completed") throw new Error("Expected read result");
    expect(result.output).toMatchObject({ id: event.id, title: "Seeded read" });
    expect(result.task).toMatchObject({ controllerStatus: "ready", outcomeStatus: "pending" });
    expect(result.action).toMatchObject({
      source: { kind: "agent_decision", decisionId: "decision-read-1" },
      status: "succeeded"
    });
    expect(result.permit).toMatchObject({ kind: "read", status: "consumed" });
    expect(db.list<ApprovalRequest>("approval_request")).toHaveLength(0);
    expect(db.list<Invocation>("invocation").map((item) => item.data.kind)).toEqual(["read"]);
    expect(() => service.submitAction({
      taskId: task.id,
      source: { kind: "agent_decision", decisionId: "decision-read-1" },
      capabilityRef: "calendar.get_event@1.0.0",
      canonicalInput: { eventId: event.id },
      rationaleSummary: "Read the event before proposing another action",
      idempotencyKey: "agent-read-1",
      completionPolicy: "return_control"
    })).not.toThrow();
    expect(db.list<Invocation>("invocation")).toHaveLength(1);
  });

  it("holds an Agent write at approval, verifies through readback, and returns control without a Receipt", () => {
    const { task } = registerAgentTask();
    const submission = submitCreate(task.id, "decision-write-1", "agent-write-1");

    expect(submission.kind).toBe("approval_required");
    if (submission.kind !== "approval_required") throw new Error("Expected approval");
    expect(service.calendar.listEvents()).toHaveLength(0);
    expect(db.list<ExecutionPermit>("execution_permit")).toHaveLength(0);
    expect(db.list<Invocation>("invocation")).toHaveLength(0);
    const replay = submitCreate(task.id, "decision-write-1", "agent-write-1");
    expect(replay.kind).toBe("approval_required");
    if (replay.kind !== "approval_required") throw new Error("Expected approval replay");
    expect(replay.action.id).toBe(submission.action.id);
    expect(replay.approval.id).toBe(submission.approval.id);
    expect(db.list<ApprovalRequest>("approval_request")).toHaveLength(1);

    const presence = service.issueApprovalPresenceChallenge(task.id, submission.approval.id);
    const decided = service.decideApproval(task.id, submission.approval.id, {
      decision: "approve",
      snapshotId: submission.approval.snapshotId,
      snapshotHash: submission.approval.snapshotHash,
      previewHash: submission.approval.previewHash,
      userPresenceToken: presence.userPresenceToken
    });

    expect(decided.task).toMatchObject({ controllerStatus: "ready", outcomeStatus: "pending" });
    expect(decided.task.receiptId).toBeUndefined();
    expect(service.listReceipts(task.id)).toHaveLength(0);
    expect(service.calendar.listEvents()).toHaveLength(1);
    const outcome = service.getActionOutcome(task.id, submission.action.id);
    expect(outcome.action.status).toBe("succeeded");
    expect(outcome.approval?.status).toBe("approved");
    expect(outcome.invocations.map((item) => item.kind).sort()).toEqual(["action", "verification"]);
    expect(outcome.verificationRuns).toEqual([
      expect.objectContaining({ status: "verified" })
    ]);
    expect(outcome.evidence).toEqual([
      expect.objectContaining({ strength: "strong", label: "Calendar event readback" })
    ]);

    const completed = service.completeTaskWithReceipt(task.id, {
      summary: "Agent goal completed with a verified calendar effect",
      actionIntentIds: [submission.action.id]
    });
    expect(completed.task).toMatchObject({
      controllerStatus: "stopped",
      outcomeStatus: "verified",
      stopReason: "completion_checked"
    });
    expect(completed.receipt).toMatchObject({
      runtimeMode: "agent",
      actionIntentIds: [submission.action.id],
      evidence: [expect.objectContaining({ strength: "strong" })]
    });
  });

  it("returns an Agent task to proposal-ready state when trusted approval is rejected", () => {
    const { task } = registerAgentTask();
    const submission = submitCreate(task.id, "decision-reject", "agent-write-reject");
    if (submission.kind !== "approval_required") throw new Error("Expected approval");
    const presence = service.issueApprovalPresenceChallenge(task.id, submission.approval.id);

    const rejected = service.decideApproval(task.id, submission.approval.id, {
      decision: "reject",
      snapshotId: submission.approval.snapshotId,
      snapshotHash: submission.approval.snapshotHash,
      previewHash: submission.approval.previewHash,
      userPresenceToken: presence.userPresenceToken
    });

    expect(rejected.task).toMatchObject({ controllerStatus: "ready", outcomeStatus: "pending" });
    expect(service.getActionOutcome(task.id, submission.action.id)).toMatchObject({
      action: { status: "rejected" },
      approval: { status: "rejected" },
      invocations: []
    });
    expect(service.listReceipts(task.id)).toHaveLength(0);
    expect(service.calendar.listEvents()).toHaveLength(0);
  });

  it("returns control on Agent approval expiry without fabricating a terminal Receipt", () => {
    let now = new Date("2026-09-01T00:00:00.000Z");
    service = new TaskService(db, { now: () => now });
    const { task } = registerAgentTask({ idSuffix: "expiry" });
    const submission = submitCreate(task.id, "decision-expiry", "agent-write-expiry");
    if (submission.kind !== "approval_required") throw new Error("Expected approval");

    now = new Date("2026-09-01T00:16:00.000Z");
    const converged = service.getTask(task.id);

    expect(converged.task).toMatchObject({ controllerStatus: "ready", outcomeStatus: "pending" });
    expect(converged.task.receiptId).toBeUndefined();
    expect(service.getActionOutcome(task.id, submission.action.id)).toMatchObject({
      action: { status: "rejected" },
      approval: { status: "invalidated" },
      invocations: []
    });
    expect(service.listReceipts(task.id)).toHaveLength(0);
    expect(service.listEvents(task.id).map((event) => event.type)).toContain("control.returned");
  });

  it("rejects conflicting idempotency replays and completion without strong verifier evidence", () => {
    const event = service.calendar.createEvent(
      {
        calendarId: "demo-calendar:primary",
        title: "Read-only evidence",
        start: "2026-09-02T09:00:00.000Z",
        end: "2026-09-02T10:00:00.000Z"
      },
      "seed-read-only"
    );
    const { task } = registerAgentTask({
      idSuffix: "idempotency",
      exposures: { "calendar.create_event": "agent", "calendar.get_event": "agent" }
    });
    const read = service.submitAction({
      taskId: task.id,
      source: { kind: "agent_decision", decisionId: "decision-read-only" },
      capabilityRef: "calendar.get_event@1.0.0",
      canonicalInput: { eventId: event.id },
      rationaleSummary: "Read an event",
      idempotencyKey: "same-key",
      completionPolicy: "return_control"
    });
    if (read.kind !== "read_completed") throw new Error("Expected read result");

    expect(() =>
      service.submitAction({
        taskId: task.id,
        source: { kind: "agent_decision", decisionId: "decision-read-only" },
        capabilityRef: "calendar.get_event@1.0.0",
        canonicalInput: { eventId: "different-event" },
        rationaleSummary: "Read an event",
        idempotencyKey: "same-key",
        completionPolicy: "return_control"
      })
    ).toThrowError(expect.objectContaining<Partial<RuntimeError>>({ code: "ActionIdempotencyConflict" }));
    expect(() =>
      service.completeTaskWithReceipt(task.id, {
        summary: "A provider read alone does not prove a requested write",
        actionIntentIds: [read.action.id]
      })
    ).toThrowError(expect.objectContaining<Partial<RuntimeError>>({ code: "CompletionEvidenceRequired" }));
    expect(service.getTask(task.id).task.controllerStatus).toBe("ready");
    expect(service.listReceipts(task.id)).toHaveLength(0);
  });

  it("does not expose verification-only capabilities to an Agent decision", () => {
    const { task } = registerAgentTask();

    expect(() =>
      service.submitAction({
        taskId: task.id,
        source: { kind: "agent_decision", decisionId: "decision-verifier" },
        capabilityRef: "calendar.get_event@1.0.0",
        canonicalInput: { eventId: "evt-forbidden" },
        rationaleSummary: "Try to invoke Morph's verifier directly",
        idempotencyKey: "agent-verifier-1",
        completionPolicy: "return_control"
      })
    ).toThrowError(expect.objectContaining<Partial<RuntimeError>>({
      code: "CapabilityVerificationOnly",
      statusCode: 403
    }));
    expect(db.list<ActionIntent>("action_intent")).toHaveLength(0);
    expect(db.list<ExecutionPermit>("execution_permit")).toHaveLength(0);
    expect(db.list<Invocation>("invocation")).toHaveLength(0);
  });

  it("enforces per-capability and global budgets before approval or effect", () => {
    const capabilityLimited = registerAgentTask({ createMaxCalls: 1 });
    const first = submitCreate(capabilityLimited.task.id, "decision-budget-first", "budget-first");
    if (first.kind !== "approval_required") throw new Error("Expected approval");
    const presence = service.issueApprovalPresenceChallenge(capabilityLimited.task.id, first.approval.id);
    service.decideApproval(capabilityLimited.task.id, first.approval.id, {
      decision: "approve",
      snapshotId: first.approval.snapshotId,
      snapshotHash: first.approval.snapshotHash,
      previewHash: first.approval.previewHash,
      userPresenceToken: presence.userPresenceToken
    });
    expect(() => submitCreate(capabilityLimited.task.id, "decision-budget-1", "budget-1")).toThrowError(
      expect.objectContaining<Partial<RuntimeError>>({ code: "CapabilityCallBudgetExceeded" })
    );
    expect(db.list<ApprovalRequest>("approval_request")).toHaveLength(1);

    const globallyLimited = registerAgentTask({ idSuffix: "global", maxCalls: 1 });
    db.put("budget_ledger", globallyLimited.task.id, {
      id: globallyLimited.task.id,
      taskId: globallyLimited.task.id,
      actionCalls: 1,
      verificationCalls: 0,
      updatedAt: "2026-09-01T00:00:00.000Z"
    });
    expect(() => submitCreate(globallyLimited.task.id, "decision-budget-2", "budget-2")).toThrowError(
      expect.objectContaining<Partial<RuntimeError>>({ code: "ActionCallBudgetExceeded" })
    );
    expect(service.calendar.listEvents()).toHaveLength(1);
    expect(db.list<ExecutionPermit>("execution_permit")).toHaveLength(2);
  });

  function registerAgentTask(options: {
    idSuffix?: string;
    createMaxCalls?: number;
    maxCalls?: number;
    exposures?: Record<string, AgentCapabilityLock["exposure"]>;
  } = {}): { task: Task; contract: AgentExecutionContract } {
    const suffix = options.idSuffix ?? createId("fixture");
    const taskId = `task_agent_${suffix}`;
    const contractId = `contract_agent_${suffix}`;
    const createdAt = "2026-09-01T00:00:00.000Z";
    const capabilityLock = workflow.capabilityLock.map((lock): AgentCapabilityLock => ({
      ...(lock as RuntimeCapabilityLockEntry),
      version: "1.0.0",
      risk: lock.semanticId === "calendar.create_event" ? "reversible_write" : "read",
      maxCalls:
        lock.semanticId === "calendar.create_event" && options.createMaxCalls !== undefined
          ? options.createMaxCalls
          : 5,
      exposure: options.exposures?.[lock.semanticId] ??
        (lock.semanticId === "calendar.get_event" ? "verification_only" : "agent")
    }));
    const contract = createAgentExecutionContract({
      id: contractId,
      taskId,
      revision: 1,
      status: "active",
      goal: "Use the demo calendar through bounded capabilities",
      input: {},
      constraints: {},
      capabilityLock,
      budgets: {
        maxSteps: 10,
        maxCalls: options.maxCalls ?? 10,
        maxWriteCalls: Math.min(3, options.maxCalls ?? 10),
        maxDenials: 2,
        maxDurationMs: 300_000
      },
      outputSchema: { type: "object" },
      successAssertions: ["calendar effect is verified"],
      minimumEvidenceStrength: "strong",
      createdAt
    });
    const task: Task = {
      id: taskId,
      mode: "agent",
      controllerStatus: "ready",
      outcomeStatus: "pending",
      input: {},
      context: {},
      contractId,
      contractRevision: contract.revision,
      contractHash: contract.contractHash,
      approvalIds: [],
      createdAt,
      updatedAt: createdAt
    };
    service.registerAgentTask(task, contract);
    return { task, contract };
  }

  function submitCreate(taskId: string, decisionId: string, idempotencyKey: string) {
    return service.submitAction({
      taskId,
      source: { kind: "agent_decision", decisionId },
      capabilityRef: "calendar.create_event@1.0.0",
      canonicalInput: {
        title: "Agent-created event",
        start: "2026-09-10T09:00:00.000Z",
        end: "2026-09-10T10:00:00.000Z",
        location: "Morph Lab"
      },
      rationaleSummary: "Create the exact calendar effect requested by the user",
      idempotencyKey,
      completionPolicy: "return_control"
    });
  }
});

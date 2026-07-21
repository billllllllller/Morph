import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { MorphDatabase } from "../src/core/storage/database.js";
import { seedDemoCalendarCapabilities } from "../src/core/capability/demo.js";
import { DemoCalendarProvider } from "../src/core/runtime/demo-calendar.js";
import { createApp } from "../src/server/app.js";
import type { ApprovalRequest } from "../src/shared/contracts.js";

const BOOTSTRAP_TOKEN = "morph-agent-bootstrap-test-token-0001";
const SECOND_BOOTSTRAP_TOKEN = "morph-agent-bootstrap-test-token-0002";
const TASK_TOKEN_SECRET = "morph-agent-task-signing-secret-for-tests-0001";

describe("external Agent Runtime Gateway", () => {
  const databases: MorphDatabase[] = [];

  afterEach(() => {
    for (const database of databases.splice(0)) database.close();
  });

  it("runs read → proposed write → trusted approval → completion without giving the Agent execution authority", async () => {
    const database = new MorphDatabase(":memory:");
    databases.push(database);
    const { app } = createApp({
      database,
      agent: {
        bootstrapToken: BOOTSTRAP_TOKEN,
        bootstrapAgentId: "test-external-agent",
        bootstrapWorkspaceId: "demo",
        taskTokenSecret: TASK_TOKEN_SECRET,
        permitSecret: "morph-agent-permit-secret-for-tests",
        policy: { targetAccountRef: "Personal" }
      }
    });

    await request(app).post("/api/v1/demo/bootstrap").send({}).expect(200);
    const created = await request(app)
      .post("/api/v1/agent/tasks")
      .set("Authorization", `Bearer ${BOOTSTRAP_TOKEN}`)
      .send({
        goal: "Inspect my calendar, schedule a verified planning block, and report completion",
        capabilityAllowlist: ["calendar.list_events", "calendar.create_event"],
        input: { calendarName: "Personal" },
        budgets: { maxSteps: 6, maxCalls: 4, maxWriteCalls: 1, maxDenials: 1 },
        outputSchema: {
          type: "object",
          additionalProperties: false,
          required: ["scheduled"],
          properties: { scheduled: { type: "boolean" } }
        }
      })
      .expect(201);

    const taskId = created.body.taskId as string;
    const taskToken = created.body.taskToken as string;
    expect(taskId).toMatch(/^task_/);
    expect(taskToken.split(".")).toHaveLength(3);
    expect(created.body.expiresAt).toBeTruthy();
    const agentAuth = { Authorization: `Bearer ${taskToken}` };

    const contractResponse = await request(app)
      .get(`/api/v1/agent/tasks/${taskId}/contract`)
      .set(agentAuth)
      .expect(200);
    const contract = contractResponse.body;
    expect(contract.mode).toBe("agent");
    expect(contract.status).toBe("active");
    expect(contract.capabilityLock).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ semanticId: "calendar.create_event", exposure: "agent" }),
        expect.objectContaining({ semanticId: "calendar.list_events", exposure: "agent" }),
        expect.objectContaining({ semanticId: "calendar.get_event", exposure: "verification_only" })
      ])
    );

    const catalog = await request(app)
      .get(`/api/v1/agent/tasks/${taskId}/catalog`)
      .set(agentAuth)
      .expect(200);
    expect(catalog.body.capabilities.map((item: { semanticId: string }) => item.semanticId)).toEqual([
      "calendar.create_event",
      "calendar.list_events"
    ]);
    expect(JSON.stringify(catalog.body)).not.toContain("calendar.get_event");
    expect(JSON.stringify(catalog.body)).not.toMatch(/credential|permit|signature/i);

    const read = await request(app)
      .post(`/api/v1/agent/tasks/${taskId}/decisions`)
      .set(agentAuth)
      .send({
        kind: "action_proposal",
        capabilityRef: "calendar.list_events@1.0.0",
        input: {},
        rationaleSummary: "Read the current calendar before proposing a write",
        idempotencyKey: "decision-read-calendar",
        decisionSequence: 1,
        contractRevision: contract.revision,
        contractHash: contract.contractHash
      })
      .expect(202);
    expect(read.body).toMatchObject({ taskId, status: "completed" });
    expect(read.body.observationRefs).toHaveLength(1);

    const readReplay = await request(app)
      .post(`/api/v1/agent/tasks/${taskId}/decisions`)
      .set(agentAuth)
      .send({
        kind: "action_proposal",
        capabilityRef: "calendar.list_events@1.0.0",
        input: {},
        rationaleSummary: "Read the current calendar before proposing a write",
        idempotencyKey: "decision-read-calendar",
        decisionSequence: 1,
        contractRevision: contract.revision,
        contractHash: contract.contractHash
      })
      .expect(202);
    expect(readReplay.body).toEqual(read.body);

    const proposedWrite = await request(app)
      .post(`/api/v1/agent/tasks/${taskId}/decisions`)
      .set(agentAuth)
      .send({
        kind: "action_proposal",
        capabilityRef: "calendar.create_event@1.0.0",
        input: {
          title: "Morph verified planning block",
          start: "2026-08-20T17:00:00.000Z",
          end: "2026-08-20T18:00:00.000Z",
          notes: "Created from an external Agent proposal"
        },
        rationaleSummary: "Schedule the requested planning block",
        idempotencyKey: "decision-create-event",
        decisionSequence: 2,
        contractRevision: contract.revision,
        contractHash: contract.contractHash
      })
      .expect(202);
    expect(proposedWrite.body.status).toBe("waiting_for_approval");
    expect(database.list("demo_calendar_event")).toHaveLength(0);

    const trustedSurface = await request(app)
      .post(`/api/v1/agent/tasks/${taskId}/trusted-surfaces/approval/open`)
      .set(agentAuth)
      .send({})
      .expect(200);
    expect(trustedSurface.body).toEqual({
      taskId,
      surface: "approval",
      status: "ready",
      url: `/runtime?taskId=${taskId}`
    });
    expect(JSON.stringify(trustedSurface.body)).not.toContain(taskToken);

    const taskBeforeApproval = await request(app).get(`/api/v1/tasks/${taskId}`).expect(200);
    expect(taskBeforeApproval.body.task.controllerStatus).toBe("waiting_for_approval");
    const approval = taskBeforeApproval.body.approvals.find(
      (item: ApprovalRequest) => item.id === proposedWrite.body.approvalId
    ) ?? taskBeforeApproval.body.approvals[0];
    expect(approval).toMatchObject({ status: "pending" });

    // A task-scoped Agent token is not a trusted-host session and cannot approve.
    await request(app)
      .post(`/api/v1/tasks/${taskId}/approvals/${approval.id}/presence-challenges`)
      .set(agentAuth)
      .send({})
      .expect(403);
    expect(database.list("demo_calendar_event")).toHaveLength(0);

    const trustedHost = request.agent(app);
    const session = await trustedHost
      .post("/api/v1/trusted-host/sessions")
      .set("Origin", "http://localhost:5173")
      .set("Sec-Fetch-Site", "same-origin")
      .send({})
      .expect(201);
    const trustedHeaders = {
      Origin: "http://localhost:5173",
      "Sec-Fetch-Site": "same-origin",
      "X-Morph-CSRF": session.body.csrfToken as string
    };
    const presence = await trustedHost
      .post(`/api/v1/tasks/${taskId}/approvals/${approval.id}/presence-challenges`)
      .set(trustedHeaders)
      .send({})
      .expect(201);
    const approved = await trustedHost
      .post(`/api/v1/tasks/${taskId}/approvals/${approval.id}/decide`)
      .set(trustedHeaders)
      .send({
        decision: "approve",
        snapshotId: approval.snapshotId,
        snapshotHash: approval.snapshotHash,
        previewHash: approval.previewHash,
        userPresenceToken: presence.body.userPresenceToken
      })
      .expect(200);
    expect(approved.body.task).toMatchObject({
      mode: "agent",
      controllerStatus: "ready",
      outcomeStatus: "pending"
    });
    expect(database.list("demo_calendar_event")).toHaveLength(1);

    const resolvedSurface = await request(app)
      .post(`/api/v1/agent/tasks/${taskId}/trusted-surfaces/approval/open`)
      .set(agentAuth)
      .send({})
      .expect(200);
    expect(resolvedSurface.body.status).toBe("not_ready");

    const agentEvents = await request(app)
      .get(`/api/v1/agent/tasks/${taskId}/events`)
      .set(agentAuth)
      .expect(200);
    const verifiedObservationEvent = agentEvents.body.events.find(
      (event: { type: string; payload?: { type?: string } }) =>
        event.type === "agent.observation" && event.payload?.type === "action_verified"
    );
    expect(verifiedObservationEvent).toBeTruthy();
    const verifiedObservationId = verifiedObservationEvent.payload.observationId as string;
    const serializedEvents = JSON.stringify(agentEvents.body);
    expect(serializedEvents).not.toContain(taskToken);
    expect(serializedEvents).not.toMatch(/permitId|connectionRef|snapshotHash|signature/i);

    const assertion = contract.successAssertions[0] as string;
    const completed = await request(app)
      .post(`/api/v1/agent/tasks/${taskId}/decisions`)
      .set(agentAuth)
      .send({
        kind: "completion_proposal",
        output: { scheduled: true },
        assertionEvidence: [{ assertion, observationRefs: [verifiedObservationId] }],
        idempotencyKey: "decision-complete",
        decisionSequence: 3,
        contractRevision: contract.revision,
        contractHash: contract.contractHash
      })
      .expect(202);
    expect(completed.body.status).toBe("completed");

    const receiptSummary = await request(app)
      .get(`/api/v1/agent/tasks/${taskId}/receipt`)
      .set(agentAuth)
      .expect(200);
    expect(receiptSummary.body).toMatchObject({ taskId, outcomeStatus: "verified" });
    expect(receiptSummary.body.integrity).toMatch(/^hmac-sha256:/);
    const fullReceipt = await request(app).get(`/api/v1/tasks/${taskId}/receipts`).expect(200);
    expect(fullReceipt.body.receipts[0]).toMatchObject({ runtimeMode: "agent", outcomeStatus: "verified" });
    expect(fullReceipt.body.receipts[0].artifactHashes.agentCompletionCheckpoint).toMatch(/^sha256:/);
    const completionObservation = database
      .list<{ type: string; provenance: { evidenceRefs: string[] } }>("agent_observation")
      .map((entity) => entity.data)
      .find((observation) => observation.type === "task_completed");
    expect(completionObservation?.provenance.evidenceRefs.length).toBeGreaterThan(0);
    expect(completionObservation?.provenance.evidenceRefs).not.toContain(
      fullReceipt.body.receipts[0].actionIntentIds[0]
    );

    const persistedJson = JSON.stringify([
      ...database.list("agent_task_token"),
      ...database.listEvents(taskId)
    ]);
    expect(persistedJson).not.toContain(taskToken);
    expect(persistedJson).not.toContain(BOOTSTRAP_TOKEN);
  });

  it("creates tasks idempotently per bootstrap principal and reissues only a fresh task grant", async () => {
    const database = new MorphDatabase(":memory:");
    databases.push(database);
    const { app } = createApp({
      database,
      agent: {
        bootstrapCredentials: [
          { token: BOOTSTRAP_TOKEN, agentId: "idempotent-agent-a", workspaceId: "demo" },
          { token: SECOND_BOOTSTRAP_TOKEN, agentId: "idempotent-agent-b", workspaceId: "demo" }
        ],
        taskTokenSecret: TASK_TOKEN_SECRET
      }
    });
    await request(app).post("/api/v1/demo/bootstrap").send({}).expect(200);

    const createAs = (token: string, body: Record<string, unknown>) => request(app)
      .post("/api/v1/agent/tasks")
      .set("Authorization", `Bearer ${token}`)
      .send(body);
    const taskRequest = {
      idempotencyKey: "sentra-create-task-1",
      goal: "Create one durable Morph Agent task",
      capabilityAllowlist: ["calendar.list_events@1.0.0"]
    };

    await createAs(BOOTSTRAP_TOKEN, { ...taskRequest, idempotencyKey: " not-trimmed " }).expect(400);
    await createAs(BOOTSTRAP_TOKEN, { ...taskRequest, idempotencyKey: "x".repeat(129) }).expect(400);

    const first = await createAs(BOOTSTRAP_TOKEN, taskRequest).expect(201);
    const replay = await createAs(BOOTSTRAP_TOKEN, taskRequest).expect(201);

    expect(replay.body.taskId).toBe(first.body.taskId);
    expect(replay.body.taskToken).not.toBe(first.body.taskToken);
    expect(database.list("task")).toHaveLength(1);
    expect(database.list("execution_contract")).toHaveLength(1);
    expect(database.list("agent_runtime_state")).toHaveLength(1);
    expect(database.list("agent_task_creation_idempotency")).toHaveLength(1);
    await request(app)
      .get(`/api/v1/agent/tasks/${first.body.taskId}/contract`)
      .set("Authorization", `Bearer ${replay.body.taskToken}`)
      .expect(200);

    const conflict = await createAs(BOOTSTRAP_TOKEN, {
      ...taskRequest,
      goal: "A different task under the same key"
    }).expect(409);
    expect(conflict.body.error.code).toBe("AgentTaskIdempotencyConflict");
    expect(database.list("task")).toHaveLength(1);

    const otherPrincipal = await createAs(SECOND_BOOTSTRAP_TOKEN, taskRequest).expect(201);
    expect(otherPrincipal.body.taskId).not.toBe(first.body.taskId);
    expect(database.list("task")).toHaveLength(2);
    const idempotencyRecords = database.list<{
      idempotencyHash: string;
      requestHash: string;
      taskId: string;
      agentId: string;
    }>("agent_task_creation_idempotency");
    expect(idempotencyRecords).toHaveLength(2);
    expect(idempotencyRecords.map((entity) => entity.data.agentId).sort()).toEqual([
      "idempotent-agent-a",
      "idempotent-agent-b"
    ]);
    for (const entity of idempotencyRecords) {
      expect(entity.data.idempotencyHash).toMatch(/^sha256:[a-f0-9]{64}$/);
      expect(entity.data.requestHash).toMatch(/^sha256:[a-f0-9]{64}$/);
      expect(entity.data.taskId).toMatch(/^task_/);
    }

    const persistedJson = JSON.stringify([
      ...idempotencyRecords,
      ...database.list("agent_task_token"),
      ...database.listEvents(first.body.taskId)
    ]);
    expect(persistedJson).not.toContain(first.body.taskToken);
    expect(persistedJson).not.toContain(replay.body.taskToken);
    expect(persistedJson).not.toContain(otherPrincipal.body.taskToken);
  });

  it("fails closed on task-token binding, sequencing, idempotency conflicts, verifier calls, and unsupported completion evidence", async () => {
    const database = new MorphDatabase(":memory:");
    databases.push(database);
    const { app } = createApp({
      database,
      agent: {
        bootstrapToken: BOOTSTRAP_TOKEN,
        taskTokenSecret: TASK_TOKEN_SECRET
      }
    });
    await request(app).post("/api/v1/demo/bootstrap").send({}).expect(200);

    const create = () => request(app)
      .post("/api/v1/agent/tasks")
      .set("Authorization", `Bearer ${BOOTSTRAP_TOKEN}`)
      .send({ goal: "Secure Agent task", capabilityAllowlist: ["calendar.create_event"] });
    const first = await create().expect(201);
    const second = await create().expect(201);
    const firstAuth = { Authorization: `Bearer ${first.body.taskToken}` };
    const firstContract = await request(app)
      .get(`/api/v1/agent/tasks/${first.body.taskId}/contract`)
      .set(firstAuth)
      .expect(200);

    await request(app)
      .get(`/api/v1/agent/tasks/${second.body.taskId}/contract`)
      .set(firstAuth)
      .expect(403);

    const base = {
      contractRevision: firstContract.body.revision,
      contractHash: firstContract.body.contractHash
    };
    await request(app)
      .post(`/api/v1/agent/tasks/${first.body.taskId}/decisions`)
      .set(firstAuth)
      .send({
        ...base,
        kind: "action_proposal",
        capabilityRef: "calendar.create_event@1.0.0",
        input: {},
        idempotencyKey: "skipped-sequence",
        decisionSequence: 2
      })
      .expect(409);
    expect(database.list("demo_calendar_event")).toHaveLength(0);

    const deniedVerifier = await request(app)
      .post(`/api/v1/agent/tasks/${first.body.taskId}/decisions`)
      .set(firstAuth)
      .send({
        ...base,
        kind: "action_proposal",
        capabilityRef: "calendar.get_event@1.0.0",
        input: { eventId: "cal_evt_fake" },
        idempotencyKey: "verifier-escalation",
        decisionSequence: 1
      })
      .expect(202);
    expect(deniedVerifier.body.status).toBe("rejected");
    expect(database.list("demo_calendar_event")).toHaveLength(0);

    const unverifiedCompletion = await request(app)
      .post(`/api/v1/agent/tasks/${first.body.taskId}/decisions`)
      .set(firstAuth)
      .send({
        ...base,
        kind: "completion_proposal",
        output: {},
        assertionEvidence: [{
          assertion: firstContract.body.successAssertions[0],
          observationRefs: deniedVerifier.body.observationRefs
        }],
        idempotencyKey: "unverified-completion",
        decisionSequence: 2
      })
      .expect(202);
    expect(unverifiedCompletion.body.status).toBe("rejected");

    const conflictPayload = {
      ...base,
      kind: "handoff_request",
      reason: "Need a human",
      idempotencyKey: "same-key",
      decisionSequence: 3
    };
    await request(app)
      .post(`/api/v1/agent/tasks/${first.body.taskId}/decisions`)
      .set(firstAuth)
      .send(conflictPayload)
      .expect(202);
    await request(app)
      .post(`/api/v1/agent/tasks/${first.body.taskId}/decisions`)
      .set(firstAuth)
      .send({ ...conflictPayload, reason: "A different request" })
      .expect(409);
  });

  it("preserves non-demo workspace binding and filters read output to the server-bound target account", async () => {
    const database = new MorphDatabase(":memory:");
    databases.push(database);
    seedDemoCalendarCapabilities(database, "team-a");
    const calendar = new DemoCalendarProvider(database, () => new Date("2026-07-20T00:00:00.000Z"));
    calendar.createEvent(
      {
        calendarId: "team-a:allowed",
        title: "Allowed account event",
        start: "2026-08-21T17:00:00.000Z",
        end: "2026-08-21T18:00:00.000Z"
      },
      "seed-allowed"
    );
    calendar.createEvent(
      {
        calendarId: "team-a:other",
        title: "Other account event",
        start: "2026-08-22T17:00:00.000Z",
        end: "2026-08-22T18:00:00.000Z"
      },
      "seed-other"
    );
    const { app } = createApp({
      database,
      agent: {
        bootstrapToken: BOOTSTRAP_TOKEN,
        bootstrapWorkspaceId: "team-a",
        taskTokenSecret: TASK_TOKEN_SECRET,
        policy: { targetAccountRef: "team-a:allowed" }
      }
    });
    const created = await request(app)
      .post("/api/v1/agent/tasks")
      .set("Authorization", `Bearer ${BOOTSTRAP_TOKEN}`)
      .send({
        goal: "Read only the policy-bound calendar",
        capabilityAllowlist: ["calendar.list_events@1.0.0"],
        budgets: { maxSteps: 2, maxCalls: 1, maxWriteCalls: 0 }
      })
      .expect(201);
    const auth = { Authorization: `Bearer ${created.body.taskToken}` };
    const contract = await request(app)
      .get(`/api/v1/agent/tasks/${created.body.taskId}/contract`)
      .set(auth)
      .expect(200);
    expect(database.get("task", created.body.taskId)?.workspaceId).toBe("team-a");
    expect(database.get("execution_contract", contract.body.id)?.workspaceId).toBe("team-a");

    await request(app)
      .post(`/api/v1/agent/tasks/${created.body.taskId}/decisions`)
      .set(auth)
      .send({
        kind: "action_proposal",
        capabilityRef: "calendar.list_events@1.0.0",
        input: {},
        idempotencyKey: "read-policy-bound-calendar",
        decisionSequence: 1,
        contractRevision: contract.body.revision,
        contractHash: contract.body.contractHash
      })
      .expect(202);
    const events = await request(app)
      .get(`/api/v1/agent/tasks/${created.body.taskId}/events`)
      .set(auth)
      .expect(200);
    const readObservation = events.body.events.find(
      (event: { type: string; payload?: { type?: string } }) =>
        event.type === "agent.observation" && event.payload?.type === "read_result"
    );
    expect(readObservation.payload.data.output.events).toEqual([
      expect.objectContaining({ title: "Allowed account event" })
    ]);
    expect(JSON.stringify(readObservation)).not.toContain("Other account event");
  });

  it("reissues an expired task-scoped grant only to the bound bootstrap principal", async () => {
    const database = new MorphDatabase(":memory:");
    databases.push(database);
    let now = new Date("2026-07-20T00:00:00.000Z");
    const { app } = createApp({
      database,
      agent: {
        bootstrapToken: BOOTSTRAP_TOKEN,
        taskTokenSecret: TASK_TOKEN_SECRET,
        taskTokenTtlSeconds: 30,
        now: () => now
      }
    });
    await request(app).post("/api/v1/demo/bootstrap").send({}).expect(200);
    const created = await request(app)
      .post("/api/v1/agent/tasks")
      .set("Authorization", `Bearer ${BOOTSTRAP_TOKEN}`)
      .send({ goal: "Refreshable task", capabilityAllowlist: ["calendar.list_events@1.0.0"] })
      .expect(201);
    now = new Date(now.getTime() + 31_000);

    const expired = await request(app)
      .get(`/api/v1/agent/tasks/${created.body.taskId}/contract`)
      .set("Authorization", `Bearer ${created.body.taskToken}`)
      .expect(401);
    expect(expired.body.error.code).toBe("AgentTaskTokenExpired");

    await request(app)
      .post(`/api/v1/agent/tasks/${created.body.taskId}/token/refresh`)
      .set("Authorization", "Bearer wrong-bootstrap-token-000000000000")
      .send({})
      .expect(401);
    const refreshed = await request(app)
      .post(`/api/v1/agent/tasks/${created.body.taskId}/token/refresh`)
      .set("Authorization", `Bearer ${BOOTSTRAP_TOKEN}`)
      .send({})
      .expect(201);
    expect(refreshed.body.taskToken).not.toBe(created.body.taskToken);
    await request(app)
      .get(`/api/v1/agent/tasks/${created.body.taskId}/contract`)
      .set("Authorization", `Bearer ${refreshed.body.taskToken}`)
      .expect(200);
  });

  it("enforces bootstrap policy and leaves reserved decisions outside the active sequence", async () => {
    const database = new MorphDatabase(":memory:");
    databases.push(database);
    const { app } = createApp({
      database,
      agent: {
        bootstrapToken: BOOTSTRAP_TOKEN,
        taskTokenSecret: TASK_TOKEN_SECRET,
        policy: {
          allowedCapabilityRefs: ["calendar.list_events@1.0.0"],
          budgetCeiling: { maxCalls: 1, maxWriteCalls: 0 },
          targetAccountRef: "server-owned-calendar"
        }
      }
    });
    await request(app).post("/api/v1/demo/bootstrap").send({}).expect(200);

    const createWith = (body: Record<string, unknown>) => request(app)
      .post("/api/v1/agent/tasks")
      .set("Authorization", `Bearer ${BOOTSTRAP_TOKEN}`)
      .send(body);

    await createWith({
      goal: "Try another account",
      capabilityAllowlist: ["calendar.list_events@1.0.0"],
      input: { calendarName: "agent-selected-calendar" },
      budgets: { maxCalls: 1, maxWriteCalls: 0 }
    }).expect(403);
    await createWith({
      goal: "Try a capability outside policy",
      capabilityAllowlist: ["calendar.create_event@1.0.0"],
      budgets: { maxCalls: 1, maxWriteCalls: 0 }
    }).expect(403);
    await createWith({
      goal: "Try a larger budget",
      capabilityAllowlist: ["calendar.list_events@1.0.0"],
      budgets: { maxCalls: 2, maxWriteCalls: 0 }
    }).expect(400);

    const created = await createWith({
      goal: "Use only the bounded read capability",
      capabilityAllowlist: ["calendar.list_events@1.0.0"],
      budgets: { maxSteps: 2, maxCalls: 1, maxWriteCalls: 0 }
    }).expect(201);
    const auth = { Authorization: `Bearer ${created.body.taskToken}` };
    const contract = await request(app)
      .get(`/api/v1/agent/tasks/${created.body.taskId}/contract`)
      .set(auth)
      .expect(200);
    expect(contract.body.constraints.targetAccountRef).toBe("server-owned-calendar");

    const decisionBinding = {
      idempotencyKey: "reserved-input-request",
      decisionSequence: 1,
      contractRevision: contract.body.revision,
      contractHash: contract.body.contractHash
    };
    const reserved = await request(app)
      .post(`/api/v1/agent/tasks/${created.body.taskId}/decisions`)
      .set(auth)
      .send({
        ...decisionBinding,
        kind: "input_request",
        title: "Need more input",
        fields: [{ name: "value", schema: { type: "string" } }]
      })
      .expect(501);
    expect(reserved.body.error.code).toBe("AgentDecisionKindNotAvailable");

    await request(app)
      .post(`/api/v1/agent/tasks/${created.body.taskId}/decisions`)
      .set(auth)
      .send({
        ...decisionBinding,
        kind: "action_proposal",
        capabilityRef: "calendar.list_events@1.0.0",
        input: {}
      })
      .expect(202);
  });
});

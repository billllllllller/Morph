import express from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  ApprovalRequest,
  CapabilityDefinition,
  CapabilityRelease,
  ReleaseBundle,
  Task
} from "../src/shared/contracts.js";
import { bootstrapMorphDemo } from "../src/core/demo/bootstrap.js";
import {
  DemoCalendarAdapter,
  DemoCalendarConnectionResolver,
  DemoCalendarProvider,
  DemoTripCapabilityAdapter,
  RuntimeError,
  StaticProviderAdapterRegistry,
  TaskService,
  type CapabilityExecutionBinding,
  type ConnectionBinding,
  type ConnectionPlanRequest,
  type ConnectionResolver,
  type ExecutionPermit,
  type Invocation,
  type OpaqueConnectionHandle,
  type ProviderAdapter,
  type ProviderInvocationContext,
  type ProviderPreviewContext,
  type ProviderReadbackInputContext,
  type ProviderReceiptContext,
  type ProviderVerificationContext,
  type ProviderVerificationPlanContext,
  type ProviderVerificationResult
} from "../src/core/runtime/index.js";
import { MorphDatabase } from "../src/core/storage/database.js";
import {
  TRUSTED_HOST_SESSION_KIND,
  type TrustedHostSession
} from "../src/core/trusted-host/index.js";
import { createTaskRouter } from "../src/server/routes/tasks.js";

const TRUSTED_HOST_ORIGIN = "http://localhost:5173";

describe("deterministic workflow runtime", () => {
  let db: MorphDatabase;
  let bundle: ReleaseBundle;
  let app: express.Express;

  beforeEach(() => {
    db = new MorphDatabase(":memory:");
    bootstrapMorphDemo(db);
    bundle = db.list<ReleaseBundle>("release_bundle", { status: "active" })[0]!.data;
    app = express();
    app.use(express.json());
    app.use("/api/v1", createTaskRouter(db));
  });

  afterEach(() => db.close());

  it("creates an immutable contract, pauses for approval, writes, reads back, and verifies", async () => {
    const created = await createTripTask(app, bundle.id);
    expect(created.status).toBe(201);
    expect(created.body.task.controllerStatus).toBe("ready");
    expect(created.body.contract.status).toBe("active");
    expect(created.body.contract.contractHash).toBe(created.body.task.contractHash);

    const started = await request(app).post(`/api/v1/tasks/${created.body.task.id}/start`).send({});
    expect(started.status).toBe(200);
    expect(started.body.task.controllerStatus).toBe("waiting_for_approval");
    expect(started.body.approvals).toHaveLength(1);

    const approval = started.body.approvals[0] as ApprovalRequest;
    expect(approval.preview).toMatchObject({
      provider: "demo-calendar",
      operation: "create_event",
      title: "Trip to Seattle",
      location: "Seattle"
    });

    const decided = await decideThroughTrustedHost(app, created.body.task.id, approval, "approve");
    expect(decided.status).toBe(200);
    expect(decided.body.task).toMatchObject({
      controllerStatus: "stopped",
      outcomeStatus: "verified",
      stopReason: "completion_checked"
    });

    const events = db.list<{ id: string; title: string }>("demo_calendar_event");
    expect(events).toHaveLength(1);
    expect(events[0]!.data.title).toBe("Trip to Seattle");
    expect(decided.body.task.context.nodeOutputs.result).toEqual({
      eventId: events[0]!.data.id,
      verificationStatus: "verified"
    });

    const invocations = db.list<Invocation>("invocation").map((entity) => entity.data);
    expect(invocations).toHaveLength(5);
    expect(invocations.map((invocation) => invocation.kind).sort()).toEqual([
      "action",
      "read",
      "read",
      "read",
      "verification"
    ]);
    expect(invocations.every((invocation) => invocation.status === "succeeded")).toBe(true);

    const receipts = await request(app).get(`/api/v1/tasks/${created.body.task.id}/receipts`);
    expect(receipts.status).toBe(200);
    expect(receipts.body.receipts).toHaveLength(1);
    expect(receipts.body.receipts[0]).toMatchObject({
      outcomeStatus: "verified",
      summary: "Calendar event created and independently read back"
    });
    expect(receipts.body.receipts[0].artifactHashes).toMatchObject({
      contract: created.body.task.contractHash,
      releaseBundle: bundle.releaseHash,
      workflowPackage: created.body.contract.workflowPackageHash
    });
    expect(receipts.body.receipts[0].evidence[0]).toMatchObject({
      label: "Calendar event readback",
      strength: "strong"
    });

    const eventStream = await request(app).get(`/api/v1/tasks/${created.body.task.id}/events`);
    expect(eventStream.status).toBe(200);
    const eventTypes = eventStream.body.events.map((event: { type: string }) => event.type);
    expect(eventTypes).toContain("approval.required");
    expect(eventTypes).toContain("verification.completed");
    expect(eventTypes).toContain("receipt.created");
    expect(eventTypes).toContain("task.completed");
  });

  it("stops without invoking the provider when approval is rejected", async () => {
    const created = await createTripTask(app, bundle.id);
    const started = await request(app).post(`/api/v1/tasks/${created.body.task.id}/start`).send({});
    const approval = started.body.approvals[0] as ApprovalRequest;

    const rejected = await decideThroughTrustedHost(app, created.body.task.id, approval, "reject");

    expect(rejected.status).toBe(200);
    expect(rejected.body.task).toMatchObject({
      controllerStatus: "stopped",
      outcomeStatus: "cancelled",
      stopReason: "approval_rejected"
    });
    expect(db.list("demo_calendar_event")).toHaveLength(0);
    expect(db.list<Invocation>("invocation").map((item) => item.data.kind)).toEqual(["read", "read", "read"]);
    expect(db.list("receipt", { status: "cancelled" })).toHaveLength(1);
  });

  it("records Unknown after a potentially effective write and never retries it", async () => {
    const created = await request(app)
      .post("/api/v1/tasks")
      .send({
        runtimePreference: "workflow",
        releaseBundleId: bundle.id,
        input: {
          title: "Uncertain provider response",
          start: "2026-08-03T09:00:00.000Z",
          end: "2026-08-03T10:00:00.000Z",
          simulateUnknownAfterCreate: true
        }
      });
    const started = await request(app).post(`/api/v1/tasks/${created.body.task.id}/start`).send({});
    const approval = started.body.approvals[0] as ApprovalRequest;
    const trustedHost = await establishTrustedHost(app);
    const userPresenceToken = await issuePresenceChallenge(trustedHost, created.body.task.id, approval.id);
    const decided = await trustedPost(
      trustedHost,
      `/api/v1/tasks/${created.body.task.id}/approvals/${approval.id}/decide`
    )
      .send({
        decision: "approve",
        snapshotId: approval.snapshotId,
        snapshotHash: approval.snapshotHash,
        previewHash: approval.previewHash,
        userPresenceToken
      });

    expect(decided.status).toBe(200);
    expect(decided.body.task).toMatchObject({ controllerStatus: "stopped", outcomeStatus: "unknown" });
    expect(db.list("demo_calendar_event")).toHaveLength(1);
    expect(db.list<Invocation>("invocation").map((item) => item.data.status)).toEqual(["unknown"]);
    expect(db.list("verification_run")).toHaveLength(0);

    const secondDecision = await trustedPost(
      trustedHost,
      `/api/v1/tasks/${created.body.task.id}/approvals/${approval.id}/decide`
    )
      .send({
        decision: "approve",
        snapshotId: approval.snapshotId,
        snapshotHash: approval.snapshotHash,
        previewHash: approval.previewHash,
        userPresenceToken
      });
    expect(secondDecision.status).toBe(409);
    expect(secondDecision.body.error.code).toBe("ApprovalAlreadyDecided");
    expect(db.list("demo_calendar_event")).toHaveLength(1);
  });

  it("rejects a consumed HMAC permit instead of executing it twice", async () => {
    const service = new TaskService(db);
    const { task } = service.createTask({
      runtimePreference: "workflow",
      releaseBundleId: bundle.id,
      input: {
        destination: "Portland",
        startDate: "2026-08-08",
        endDate: "2026-08-09",
        budget: 300
      }
    });
    const started = service.startTask(task.id);
    const approval = started.approvals[0]!;
    const presence = service.issueApprovalPresenceChallenge(task.id, approval.id);
    service.decideApproval(task.id, approval.id, {
      decision: "approve",
      snapshotId: approval.snapshotId,
      snapshotHash: approval.snapshotHash,
      previewHash: approval.previewHash,
      userPresenceToken: presence.userPresenceToken
    });
    const actionPermit = db
      .list<ExecutionPermit>("execution_permit")
      .map((entity) => entity.data)
      .find((permit) => permit.kind === "action")!;

    expect(actionPermit.status).toBe("consumed");
    expect(() => service.executePermit(actionPermit.id)).toThrowError(
      expect.objectContaining<Partial<RuntimeError>>({ code: "PermitAlreadyUsed", statusCode: 409 })
    );
    expect(db.list("demo_calendar_event")).toHaveLength(1);
  });

  it("lists tasks and resumes event streams from a sequence cursor", async () => {
    const created = await createTripTask(app, bundle.id);
    await request(app).post(`/api/v1/tasks/${created.body.task.id}/start`).send({});

    const list = await request(app).get("/api/v1/tasks");
    expect(list.status).toBe(200);
    expect(list.body.tasks.map((task: Task) => task.id)).toContain(created.body.task.id);

    const allEvents = await request(app).get(`/api/v1/tasks/${created.body.task.id}/events`);
    const cursor = allEvents.body.events[1].sequence as number;
    const resumed = await request(app).get(
      `/api/v1/tasks/${created.body.task.id}/events?after=${cursor}`
    );
    expect(resumed.status).toBe(200);
    expect(resumed.body.events.every((event: { sequence: number }) => event.sequence > cursor)).toBe(true);
  });

  it("cancels an active task idempotently and invalidates its pending approval", async () => {
    const created = await createTripTask(app, bundle.id);
    const started = await request(app).post(`/api/v1/tasks/${created.body.task.id}/start`).send({});
    const approval = started.body.approvals[0] as ApprovalRequest;

    const cancelled = await request(app).post(`/api/v1/tasks/${created.body.task.id}/control/cancel`).send({});
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.task).toMatchObject({
      controllerStatus: "stopped",
      outcomeStatus: "cancelled",
      stopReason: "user_cancelled"
    });

    const approvals = await request(app).get(`/api/v1/tasks/${created.body.task.id}/approvals`);
    expect(approvals.status).toBe(200);
    expect(approvals.body.approvals).toEqual([
      expect.objectContaining({ id: approval.id, status: "invalidated" })
    ]);
    expect(db.list("demo_calendar_event")).toHaveLength(0);

    const cancelledAgain = await request(app).post(`/api/v1/tasks/${created.body.task.id}/control/cancel`).send({});
    expect(cancelledAgain.status).toBe(200);
    expect(cancelledAgain.body.task.receiptId).toBe(cancelled.body.task.receiptId);
    expect(db.list("receipt", { status: "cancelled" })).toHaveLength(1);
  });

  it("rejects missing, null, cross-site, and CSRF-less trusted-host requests before any write", async () => {
    const created = await createTripTask(app, bundle.id);
    const started = await request(app).post(`/api/v1/tasks/${created.body.task.id}/start`).send({});
    const approval = started.body.approvals[0] as ApprovalRequest;

    const challenge = await request(app)
      .post(`/api/v1/tasks/${created.body.task.id}/approvals/${approval.id}/presence-challenges`)
      .send({});
    expect(challenge.status).toBe(403);
    expect(challenge.body.error.code).toBe("TrustedHostOriginRequired");

    const decision = await request(app)
      .post(`/api/v1/tasks/${created.body.task.id}/approvals/${approval.id}/decide`)
      .set("Origin", "null")
      .send({
        decision: "approve",
        snapshotId: approval.snapshotId,
        snapshotHash: approval.snapshotHash,
        previewHash: approval.previewHash,
        userPresenceToken: "forged"
      });
    expect(decision.status).toBe(403);
    expect(decision.body.error.code).toBe("TrustedHostOriginRequired");

    const missingCookie = await request(app)
      .post(`/api/v1/tasks/${created.body.task.id}/approvals/${approval.id}/presence-challenges`)
      .set("Origin", TRUSTED_HOST_ORIGIN)
      .set("Sec-Fetch-Site", "same-origin")
      .set("X-Morph-CSRF", "forged")
      .send({});
    expect(missingCookie.status).toBe(403);
    expect(missingCookie.body.error.code).toBe("TrustedHostSessionRequired");

    const trustedHost = await establishTrustedHost(app);
    const missingCsrf = await trustedHost.agent
      .post(`/api/v1/tasks/${created.body.task.id}/approvals/${approval.id}/presence-challenges`)
      .set("Origin", TRUSTED_HOST_ORIGIN)
      .set("Sec-Fetch-Site", "same-origin")
      .send({});
    expect(missingCsrf.status).toBe(403);
    expect(missingCsrf.body.error.code).toBe("TrustedHostCsrfRequired");

    const crossSite = await trustedHost.agent
      .post(`/api/v1/tasks/${created.body.task.id}/approvals/${approval.id}/presence-challenges`)
      .set("Origin", TRUSTED_HOST_ORIGIN)
      .set("Sec-Fetch-Site", "cross-site")
      .set("X-Morph-CSRF", trustedHost.csrfToken)
      .send({});
    expect(crossSite.status).toBe(403);
    expect(crossSite.body.error.code).toBe("TrustedHostCrossSiteRejected");

    const trustedChallenge = await issuePresenceChallenge(
      trustedHost,
      created.body.task.id,
      approval.id
    );
    const forgedDecision = await trustedPost(
      trustedHost,
      `/api/v1/tasks/${created.body.task.id}/approvals/${approval.id}/decide`
    )
      .send({
        decision: "approve",
        snapshotId: approval.snapshotId,
        snapshotHash: approval.snapshotHash,
        previewHash: approval.previewHash,
        userPresenceToken: `${trustedChallenge}tampered`
      });
    expect(forgedDecision.status).toBe(403);
    expect(forgedDecision.body.error.code).toBe("UserPresenceBindingMismatch");
    expect(db.list("demo_calendar_event")).toHaveLength(0);
    expect(db.list("approval_presence_challenge")).toHaveLength(1);
    expect(db.list<ExecutionPermit>("execution_permit").map((item) => item.data.kind)).toEqual(["read", "read", "read"]);
    expect(db.get<Task>("task", created.body.task.id)?.data.controllerStatus).toBe("waiting_for_approval");
  });

  it("expires a trusted-host session and denies approval before provider effect", async () => {
    const created = await createTripTask(app, bundle.id);
    const started = await request(app).post(`/api/v1/tasks/${created.body.task.id}/start`).send({});
    const approval = started.body.approvals[0] as ApprovalRequest;
    const trustedHost = await establishTrustedHost(app);
    const stored = db.list<TrustedHostSession>(TRUSTED_HOST_SESSION_KIND, { status: "active" })[0]!;
    db.put(
      TRUSTED_HOST_SESSION_KIND,
      stored.id,
      { ...stored.data, expiresAt: "2000-01-01T00:00:00.000Z" },
      { status: "active" }
    );

    const denied = await trustedPost(
      trustedHost,
      `/api/v1/tasks/${created.body.task.id}/approvals/${approval.id}/presence-challenges`
    ).send({});
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe("TrustedHostSessionExpired");
    expect(db.list("demo_calendar_event")).toHaveLength(0);
    expect(db.list("approval_presence_challenge")).toHaveLength(0);
    expect(db.get<Task>("task", created.body.task.id)?.data.controllerStatus).toBe("waiting_for_approval");
  });

  it("stores only hashes for trusted-host session and CSRF credentials", async () => {
    const nullOrigin = await request(app)
      .post("/api/v1/trusted-host/sessions")
      .set("Origin", "null")
      .send({});
    expect(nullOrigin.status).toBe(403);
    expect(nullOrigin.body.error.code).toBe("TrustedHostOriginRequired");

    const forbiddenOrigin = await request(app)
      .post("/api/v1/trusted-host/sessions")
      .set("Origin", "https://attacker.example")
      .set("Sec-Fetch-Site", "same-origin")
      .send({});
    expect(forbiddenOrigin.status).toBe(403);
    expect(forbiddenOrigin.body.error.code).toBe("TrustedHostOriginForbidden");

    const crossSite = await request(app)
      .post("/api/v1/trusted-host/sessions")
      .set("Origin", TRUSTED_HOST_ORIGIN)
      .set("Sec-Fetch-Site", "cross-site")
      .send({});
    expect(crossSite.status).toBe(403);
    expect(crossSite.body.error.code).toBe("TrustedHostCrossSiteRejected");
    expect(db.list(TRUSTED_HOST_SESSION_KIND)).toHaveLength(0);

    const trustedHost = await establishTrustedHost(app);
    const stored = db.list<TrustedHostSession>(TRUSTED_HOST_SESSION_KIND, { status: "active" })[0]!;
    const serialized = JSON.stringify(stored.data);

    expect(stored.data.sessionTokenHash).toMatch(/^sha256:/);
    expect(stored.data.csrfTokenHash).toMatch(/^sha256:/);
    expect(serialized).not.toContain(trustedHost.csrfToken);
    expect(trustedHost.setCookie).not.toContain(trustedHost.csrfToken);
    const rawSessionToken = trustedHost.setCookie.split("=", 2)[1]?.split(";", 1)[0]?.split(".")[1];
    expect(rawSessionToken).toBeTruthy();
    expect(serialized).not.toContain(rawSessionToken);
    expect(trustedHost.setCookie).toContain("HttpOnly");
    expect(trustedHost.setCookie).toContain("SameSite=Strict");
  });

  it("fails before effect when the exact readback release is unavailable", async () => {
    const readDefinition = db
      .list<CapabilityDefinition>("capability_definition")
      .map((item) => item.data)
      .find((item) => item.semanticId === "calendar.get_event")!;
    const readRelease = db
      .list<CapabilityRelease>("capability_release")
      .map((item) => item.data)
      .find((item) => item.definitionId === readDefinition.id)!;
    db.put("capability_release", readRelease.id, { ...readRelease, status: "paused" }, { status: "paused" });
    const created = await createTripTask(app, bundle.id);

    const started = await request(app).post(`/api/v1/tasks/${created.body.task.id}/start`).send({});
    expect(started.status).toBe(409);
    expect(started.body.error.code).toBe("CapabilityLockInvalid");
    expect(db.list("demo_calendar_event")).toHaveLength(0);
    expect(db.list("action_intent")).toHaveLength(0);
    expect(db.list("approval_request")).toHaveLength(0);
    expect(db.list("execution_permit")).toHaveLength(0);
    expect(db.list("invocation")).toHaveLength(0);
    expect(db.get<Task>("task", created.body.task.id)?.data).toMatchObject({
      controllerStatus: "stopped",
      outcomeStatus: "failed",
      stopReason: "CapabilityLockInvalid"
    });
    expect(db.list("receipt", { status: "failed" })).toHaveLength(1);
  });

  it("fails before approval and effect when no exact provider adapter is registered", () => {
    const service = new TaskService(db, {
      providerAdapterRegistry: new StaticProviderAdapterRegistry([])
    });
    const { task } = service.createTask({
      releaseBundleId: bundle.id,
      input: tripInput("No adapter")
    });

    expect(() => service.startTask(task.id)).toThrowError(
      expect.objectContaining<Partial<RuntimeError>>({
        code: "ProviderAdapterUnavailable",
        statusCode: 409
      })
    );
    expect(service.getTask(task.id).task).toMatchObject({
      controllerStatus: "stopped",
      outcomeStatus: "failed",
      stopReason: "ProviderAdapterUnavailable"
    });
    expect(db.list("action_intent")).toHaveLength(0);
    expect(db.list("approval_request")).toHaveLength(0);
    expect(db.list("execution_permit")).toHaveLength(0);
    expect(db.list("invocation")).toHaveLength(0);
    expect(db.list("demo_calendar_event")).toHaveLength(0);
  });

  it("fails before approval and effect when the required connection cannot be planned", () => {
    const unavailable: ConnectionResolver = {
      plan() {
        throw new RuntimeError(409, "ConnectionUnavailable", "The selected account is disconnected");
      },
      resolve() {
        throw new Error("resolve must not run when planning failed");
      },
      release() {
        throw new Error("release must not run when planning failed");
      }
    };
    const service = new TaskService(db, { connectionResolver: unavailable });
    const { task } = service.createTask({ releaseBundleId: bundle.id, input: tripInput("Offline") });

    expect(() => service.startTask(task.id)).toThrowError(
      expect.objectContaining<Partial<RuntimeError>>({ code: "ConnectionUnavailable", statusCode: 409 })
    );
    expect(service.getTask(task.id).task).toMatchObject({
      controllerStatus: "stopped",
      outcomeStatus: "failed",
      stopReason: "ConnectionUnavailable"
    });
    expect(db.list("action_intent")).toHaveLength(0);
    expect(db.list("approval_request")).toHaveLength(0);
    expect(db.list("execution_permit")).toHaveLength(0);
    expect(db.list("invocation")).toHaveLength(0);
    expect(db.list("demo_calendar_event")).toHaveLength(0);
  });

  it("invokes the exact permit-bound implementation/account/scopes without persisting opaque handles", () => {
    const calendar = new DemoCalendarProvider(db);
    const delegate = new DemoCalendarAdapter(calendar);
    const adapter = new RecordingProviderAdapter(delegate);
    const opaqueSecret = "opaque-access-token-never-persist";
    const resolver = new RecordingConnectionResolver(opaqueSecret);
    const service = new TaskService(db, {
      calendarProvider: calendar,
      providerAdapterRegistry: new StaticProviderAdapterRegistry([adapter, new DemoTripCapabilityAdapter()]),
      connectionResolver: resolver
    });
    const { task } = service.createTask({
      releaseBundleId: bundle.id,
      input: { ...tripInput("Exact binding"), calendarName: "account:team-calendar" }
    });
    const approval = service.startTask(task.id).approvals[0]!;
    const presence = service.issueApprovalPresenceChallenge(task.id, approval.id);
    const completed = service.decideApproval(task.id, approval.id, {
      decision: "approve",
      snapshotId: approval.snapshotId,
      snapshotHash: approval.snapshotHash,
      previewHash: approval.previewHash,
      userPresenceToken: presence.userPresenceToken
    });

    expect(completed.task.outcomeStatus).toBe("verified");
    expect(adapter.invocations).toHaveLength(2);
    for (const invocation of adapter.invocations) {
      expect(invocation.capability.package.implementation.id).toBe(invocation.permit.implementationId);
      expect(invocation.capability.package.version).toBe(invocation.permit.implementationVersion);
      expect(invocation.capability.package.packageDigest).toBe(invocation.permit.packageDigest);
      expect(invocation.connection.targetAccountRef).toBe("account:team-calendar");
      expect(invocation.connection.connectionRef).toBe(invocation.permit.connectionRef);
      expect(invocation.connection.scopes).toEqual(invocation.permit.requiredScopes);
      expect(invocation.connection.scopes).toEqual(
        [...invocation.capability.definition.auth.requiredScopes].sort()
      );
    }
    expect(resolver.resolved).toHaveLength(5);
    expect(resolver.released).toHaveLength(5);
    expect(resolver.released.every((handle) => handle.opaque === resolver.opaque)).toBe(true);

    const persistedEntities = db.sqlite
      .prepare("SELECT data FROM entities")
      .all()
      .map((row) => (row as { data: string }).data)
      .join("\n");
    const persistedEvents = db.sqlite
      .prepare("SELECT payload FROM stream_events")
      .all()
      .map((row) => (row as { payload: string }).payload)
      .join("\n");
    expect(persistedEntities).not.toContain(opaqueSecret);
    expect(persistedEvents).not.toContain(opaqueSecret);
    expect(JSON.stringify(service.listReceipts(task.id))).not.toContain(opaqueSecret);
  });

  it("rejects invalid workflow input before creating a task", async () => {
    const invalidInputs = [
      { destination: "Seattle", budget: 500 },
      {
        destination: "Seattle",
        startDate: "2026-08-10",
        endDate: "2026-08-09",
        budget: 500
      },
      {
        destination: "Seattle",
        startDate: "2026-08-10",
        endDate: "2026-08-11",
        budget: -1
      },
      { ...tripInput("Seattle"), placeLimit: 2.5 },
      { ...tripInput("Seattle"), mobilityMode: "teleport" }
    ];
    for (const input of invalidInputs) {
      const response = await request(app).post("/api/v1/tasks").send({
        runtimePreference: "workflow",
        releaseBundleId: bundle.id,
        input
      });
      expect(response.status).toBe(400);
      expect(response.body.error.code).toBe("TaskInputInvalid");
    }

    const invalidCalendar = await request(app).post("/api/v1/tasks").send({
      runtimePreference: "workflow",
      releaseBundleId: bundle.id,
      input: {
        title: "Backwards event",
        start: "2026-08-11T10:00:00.000Z",
        end: "2026-08-11T09:00:00.000Z"
      }
    });
    expect(invalidCalendar.status).toBe(400);
    expect(invalidCalendar.body.error.code).toBe("InvalidCalendarEvent");
    expect(db.list("task")).toHaveLength(0);
    expect(db.list("execution_contract")).toHaveLength(0);
  });

  it("terminates with a receipt when approval expires", () => {
    let currentTime = new Date("2026-08-01T00:00:00.000Z");
    const service = new TaskService(db, { now: () => currentTime });
    const { task } = service.createTask({
      releaseBundleId: bundle.id,
      input: { destination: "Seattle", startDate: "2026-08-10", endDate: "2026-08-11", budget: 400 }
    });
    const approval = service.startTask(task.id).approvals[0]!;
    const presence = service.issueApprovalPresenceChallenge(task.id, approval.id);
    currentTime = new Date("2026-08-01T00:16:00.000Z");

    expect(() =>
      service.decideApproval(task.id, approval.id, {
        decision: "approve",
        snapshotId: approval.snapshotId,
        snapshotHash: approval.snapshotHash,
        previewHash: approval.previewHash,
        userPresenceToken: presence.userPresenceToken
      })
    ).toThrowError(expect.objectContaining<Partial<RuntimeError>>({ code: "ApprovalExpired" }));
    expect(service.getTask(task.id).task).toMatchObject({
      controllerStatus: "stopped",
      outcomeStatus: "cancelled",
      stopReason: "approval_expired"
    });
    expect(service.listReceipts(task.id)).toHaveLength(1);
    expect(service.listApprovals(task.id)[0]).toMatchObject({ status: "invalidated" });
    expect(db.list("resolved_invocation_snapshot", { status: "invalidated" })).toHaveLength(1);
    expect(db.list("approval_presence_challenge", { status: "invalidated" })).toHaveLength(1);
    expect(db.list<ExecutionPermit>("execution_permit").map((item) => item.data.kind)).toEqual(["read", "read", "read"]);
    expect(db.list<Invocation>("invocation").map((item) => item.data.kind)).toEqual(["read", "read", "read"]);
    expect(db.list("demo_calendar_event")).toHaveLength(0);
  });

  it("converges an unattended expired approval on lifecycle reads exactly once", () => {
    let currentTime = new Date("2026-08-01T00:00:00.000Z");
    const service = new TaskService(db, { now: () => currentTime });
    const { task } = service.createTask({
      releaseBundleId: bundle.id,
      input: { destination: "Seattle", startDate: "2026-08-10", endDate: "2026-08-11", budget: 400 }
    });
    const approval = service.startTask(task.id).approvals[0]!;
    service.issueApprovalPresenceChallenge(task.id, approval.id);
    currentTime = new Date("2026-08-01T00:16:00.000Z");

    const converged = service.getTask(task.id);
    expect(converged.task).toMatchObject({
      controllerStatus: "stopped",
      outcomeStatus: "cancelled",
      stopReason: "approval_expired"
    });
    const receiptId = converged.task.receiptId;
    expect(receiptId).toBeTruthy();

    expect(service.listTasks().find((item) => item.id === task.id)?.receiptId).toBe(receiptId);
    expect(service.listApprovals(task.id)).toEqual([
      expect.objectContaining({ id: approval.id, status: "invalidated" })
    ]);
    expect(service.listReceipts(task.id)).toEqual([
      expect.objectContaining({ id: receiptId, outcomeStatus: "cancelled" })
    ]);
    expect(service.listEvents(task.id).filter((event) => event.type === "approval.expired")).toHaveLength(1);
    expect(service.listEvents(task.id).filter((event) => event.type === "receipt.created")).toHaveLength(1);

    expect(db.list("receipt", { status: "cancelled" })).toHaveLength(1);
    expect(db.list("resolved_invocation_snapshot", { status: "invalidated" })).toHaveLength(1);
    expect(db.list("approval_presence_challenge", { status: "invalidated" })).toHaveLength(1);
    expect(db.list<ExecutionPermit>("execution_permit").map((item) => item.data.kind)).toEqual(["read", "read", "read"]);
    expect(db.list<Invocation>("invocation").map((item) => item.data.kind)).toEqual(["read", "read", "read"]);
    expect(db.list("demo_calendar_event")).toHaveLength(0);
  });
});

function createTripTask(app: express.Express, releaseBundleId: string) {
  return request(app)
    .post("/api/v1/tasks")
    .send({
      goal: "Plan and schedule a Seattle trip",
      runtimePreference: "workflow",
      releaseBundleId,
      input: {
        destination: "Seattle",
        startDate: "2026-08-01",
        endDate: "2026-08-02",
        budget: 600,
        interests: ["coffee", "architecture"],
        calendarName: "Primary",
        timezone: "America/Los_Angeles"
      }
    });
}

function tripInput(destination: string): Record<string, unknown> {
  return {
    destination,
    startDate: "2026-08-01",
    endDate: "2026-08-02",
    budget: 600,
    interests: ["architecture"],
    timezone: "America/Los_Angeles"
  };
}

class RecordingProviderAdapter implements ProviderAdapter {
  readonly id = "recording.demo-calendar";
  readonly invocations: ProviderInvocationContext[] = [];

  constructor(private readonly delegate: DemoCalendarAdapter) {}

  supports(capability: CapabilityExecutionBinding): boolean {
    return this.delegate.supports(capability);
  }

  validateInput(context: ProviderPreviewContext): void {
    this.delegate.validateInput(context);
  }

  previewEffect(context: ProviderPreviewContext): Record<string, unknown> {
    return this.delegate.previewEffect(context);
  }

  invoke(context: ProviderInvocationContext): unknown {
    this.invocations.push(context);
    return this.delegate.invoke(context);
  }

  verificationAssertion(context: ProviderVerificationPlanContext): string {
    return this.delegate.verificationAssertion(context);
  }

  buildReadbackInput(context: ProviderReadbackInputContext): Record<string, unknown> {
    return this.delegate.buildReadbackInput(context);
  }

  verifyReadback(context: ProviderVerificationContext): ProviderVerificationResult {
    return this.delegate.verifyReadback(context);
  }

  receiptSummary(context: ProviderReceiptContext): string {
    return this.delegate.receiptSummary(context);
  }
}

class RecordingConnectionResolver implements ConnectionResolver {
  readonly opaque: { accessToken: string };
  readonly resolved: ConnectionBinding[] = [];
  readonly released: OpaqueConnectionHandle[] = [];
  private readonly delegate = new DemoCalendarConnectionResolver();

  constructor(accessToken: string) {
    this.opaque = { accessToken };
  }

  plan(request: ConnectionPlanRequest): ConnectionBinding {
    return this.delegate.plan(request);
  }

  resolve(binding: ConnectionBinding, capability: CapabilityExecutionBinding): OpaqueConnectionHandle {
    this.resolved.push({ ...binding, scopes: [...binding.scopes] });
    // The opaque object deliberately contains a recognizable secret so the
    // persistence assertion proves it never crosses the execution boundary.
    return { ...this.delegate.resolve(binding, capability), opaque: this.opaque };
  }

  release(handle: OpaqueConnectionHandle): void {
    this.released.push(handle);
  }
}

async function establishTrustedHost(app: express.Express) {
  const agent = request.agent(app);
  const response = await agent
    .post("/api/v1/trusted-host/sessions")
    .set("Origin", TRUSTED_HOST_ORIGIN)
    .set("Sec-Fetch-Site", "same-origin")
    .send({})
    .expect(201);
  return {
    agent,
    csrfToken: response.body.csrfToken as string,
    setCookie: response.headers["set-cookie"]?.join(";") ?? ""
  };
}

type TrustedTestHost = Awaited<ReturnType<typeof establishTrustedHost>>;

function trustedPost(host: TrustedTestHost, path: string) {
  return host.agent
    .post(path)
    .set("Origin", TRUSTED_HOST_ORIGIN)
    .set("Sec-Fetch-Site", "same-origin")
    .set("X-Morph-CSRF", host.csrfToken);
}

async function issuePresenceChallenge(
  host: TrustedTestHost,
  taskId: string,
  approvalId: string
): Promise<string> {
  const response = await trustedPost(
    host,
    `/api/v1/tasks/${taskId}/approvals/${approvalId}/presence-challenges`
  )
    .send({})
    .expect(201);
  return response.body.userPresenceToken as string;
}

async function decideThroughTrustedHost(
  app: express.Express,
  taskId: string,
  approval: ApprovalRequest,
  decision: "approve" | "reject"
) {
  const trustedHost = await establishTrustedHost(app);
  const userPresenceToken = await issuePresenceChallenge(trustedHost, taskId, approval.id);
  return trustedPost(trustedHost, `/api/v1/tasks/${taskId}/approvals/${approval.id}/decide`)
    .send({
      decision,
      snapshotId: approval.snapshotId,
      snapshotHash: approval.snapshotHash,
      previewHash: approval.previewHash,
      userPresenceToken
    });
}

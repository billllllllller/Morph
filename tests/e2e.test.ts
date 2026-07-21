import request from "supertest";
import { describe, expect, it } from "vitest";
import { MorphDatabase } from "../src/core/storage/database.js";
import { createApp } from "../src/server/app.js";
import type { ApprovalRequest } from "../src/shared/contracts.js";

describe("Morph V1 full vertical slice", () => {
  it("turns an OpenAPI contract into a published user workflow and a verified effect", async () => {
    const database = new MorphDatabase(":memory:");
    const { app } = createApp({ database });
    try {
      const bootstrap = await request(app).post("/api/v1/demo/bootstrap").send({}).expect(200);
      expect(bootstrap.body.capabilities.registry).toHaveLength(8);
      expect(bootstrap.body.workflow.project.status).toBe("published");
      const releaseBundleId = bootstrap.body.workflow.releaseBundle.id as string;

      const created = await request(app)
        .post("/api/v1/tasks")
        .send({
          goal: "Plan and schedule a controlled Seattle trip",
          runtimePreference: "workflow",
          releaseBundleId,
          input: {
            destination: "Seattle",
            startDate: "2026-08-15",
            endDate: "2026-08-16",
            budget: 600,
            interests: ["food", "neighborhoods", "views"],
            calendarName: "Personal",
            timezone: "America/Los_Angeles"
          }
        })
        .expect(201);
      const taskId = created.body.task.id as string;

      const started = await request(app).post(`/api/v1/tasks/${taskId}/start`).send({}).expect(200);
      expect(started.body.task.controllerStatus).toBe("waiting_for_approval");
      const approval = started.body.approvals[0] as ApprovalRequest;
      expect(approval.preview).toMatchObject({
        provider: "demo-calendar",
        operation: "create_event",
        title: "Trip to Seattle"
      });

      const trustedHost = request.agent(app);
      const session = await trustedHost
        .post("/api/v1/trusted-host/sessions")
        .set("Origin", "http://localhost:5173")
        .set("Sec-Fetch-Site", "same-origin")
        .send({})
        .expect(201);
      expect(session.headers["set-cookie"]?.[0]).toContain("HttpOnly");
      expect(session.headers["set-cookie"]?.[0]).toContain("SameSite=Strict");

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

      const completed = await trustedHost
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
      expect(completed.body.task).toMatchObject({
        controllerStatus: "stopped",
        outcomeStatus: "verified",
        stopReason: "completion_checked"
      });

      const receipts = await request(app).get(`/api/v1/tasks/${taskId}/receipts`).expect(200);
      expect(receipts.body.receipts[0]).toMatchObject({
        runtimeMode: "workflow",
        outcomeStatus: "verified",
        summary: "Calendar event created and independently read back"
      });
      expect(receipts.body.receipts[0].artifactHashes).toMatchObject({
        contract: expect.stringMatching(/^sha256:/)
      });
      expect(receipts.body.receipts[0].evidence[0].strength).toBe("strong");

      const agent = await request(app).post("/api/v1/agent/tasks").send({ goal: "same goal" }).expect(503);
      expect(agent.body.error.code).toBe("AgentBootstrapNotConfigured");
    } finally {
      database.close();
    }
  });
});

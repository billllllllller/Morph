import request from "supertest";
import { afterEach, describe, expect, it } from "vitest";
import { MorphDatabase } from "../src/core/storage/database.js";
import { createApp } from "../src/server/app.js";

describe("reserved external Agent boundary", () => {
  const databases: MorphDatabase[] = [];

  afterEach(() => {
    for (const database of databases.splice(0)) database.close();
  });

  it("describes both integration interfaces without pretending an Agent is configured", async () => {
    const database = new MorphDatabase(":memory:");
    databases.push(database);
    const { app } = createApp({ database });

    const response = await request(app).get("/api/v1/integrations/agent").expect(200);

    expect(response.body.configured).toBe(false);
    expect(response.body.buildTimeAdapter).toMatchObject({ configured: false, status: "reserved" });
    expect(response.body.buildTimeAdapter.runKinds).toContain("workflow");
    expect(response.body.runtimeGateway.decisionKinds).toEqual([
      "action_proposal",
      "handoff_request",
      "completion_proposal"
    ]);
    expect(response.body.securityBoundary.agentCannot).toContain("Approve a consequential effect");
    expect(response.body.endpoints.map((endpoint: { path: string }) => endpoint.path)).toEqual(
      expect.arrayContaining([
        "/api/v1/agent/tasks/{taskId}/token/refresh",
        "/api/v1/agent/tasks/{taskId}/trusted-surfaces/approval/open"
      ])
    );
  });

  it("fails explicitly when the implemented gateway has no bootstrap credential", async () => {
    const database = new MorphDatabase(":memory:");
    databases.push(database);
    const { app } = createApp({ database });

    const response = await request(app)
      .post("/api/v1/agent/tasks")
      .send({ goal: "Plan a trip", capabilityAllowlist: [] })
      .expect(503);

    expect(response.body.error.code).toBe("AgentBootstrapNotConfigured");

    const sharedTaskRoute = await request(app)
      .post("/api/v1/tasks")
      .send({ goal: "Plan a trip", runtimePreference: "agent", input: {} })
      .expect(501);

    expect(sharedTaskRoute.body.error.code).toBe("AGENT_NOT_CONFIGURED");
  });
});

import request from "supertest";
import { describe, expect, it } from "vitest";
import {
  isSupportedTripExperienceBundle,
  renderLegacyTripExperienceBundle,
  renderLocaleStableTripExperienceBundle
} from "../src/core/experience/bundle.js";
import { MorphDatabase } from "../src/core/storage/database.js";
import { createApp } from "../src/server/app.js";
import type { ExperienceArtifact, ExperienceBundle, ReleaseBundle } from "../src/shared/contracts.js";

describe("deterministic Experience bundle and action bridge", () => {
  it("serves real self-contained HTML with a network-denying CSP and content address", async () => {
    const database = new MorphDatabase(":memory:");
    const { app } = createApp({ database });
    try {
      const { experience, release } = await bootstrap(app);
      const response = await request(app)
        .get(`/api/v1/experience-artifacts/${experience.id}/bundle`)
        .expect(200)
        .expect("content-type", /text\/html/);

      expect(response.headers["content-security-policy"]).toContain("default-src 'none'");
      expect(response.headers["content-security-policy"]).toContain("connect-src 'none'");
      expect(response.headers["content-security-policy"]).toContain("form-action 'none'");
      expect(response.headers["content-security-policy"]).toContain("base-uri 'none'");
      expect(response.headers["content-security-policy"]).toContain("frame-ancestors 'self'");
      expect(response.headers["x-content-type-options"]).toBe("nosniff");
      expect(response.headers["referrer-policy"]).toBe("no-referrer");
      expect(response.headers["cache-control"]).toContain("immutable");
      expect(response.headers["x-morph-content-hash"]).toBe(experience.bundleContentHash);
      expect(response.text).toContain("<!doctype html>");
      expect(response.text).toContain('<form id="trip-form"');
      expect(response.text).toContain('channel: "morph-experience"');
      expect(response.text).toContain('channel !== "morph-host"');
      expect(response.text).toContain('actionId: "trip.submit"');
      expect(response.text).toContain('button.addEventListener("click", submitAction)');
      expect(response.text).toContain("crypto.getRandomValues");
      expect(response.text).toContain(`const artifactId = "${experience.id}"`);
      expect(response.text).toContain('name="startDate" type="text"');
      expect(response.text).toContain('placeholder="YYYY-MM-DD"');
      expect(response.text).not.toContain('type="date"');
      expect(isSupportedTripExperienceBundle(renderLegacyTripExperienceBundle(experience.id), experience.id)).toBe(true);
      expect(isSupportedTripExperienceBundle(renderLocaleStableTripExperienceBundle(experience.id), experience.id)).toBe(true);

      for (const forbidden of [
        "demo-calendar",
        "calendar.create_event",
        "Authorization",
        "Bearer ",
        "client_secret",
        "http://",
        "https://",
        "fetch(",
        "XMLHttpRequest",
        "WebSocket"
      ]) {
        expect(response.text).not.toContain(forbidden);
      }
      expect(release.experienceArtifactHash).toBe(experience.bundleHash);
    } finally {
      database.close();
    }
  });

  it("accepts trip.submit once, validates through TaskService and stops at trusted approval", async () => {
    const database = new MorphDatabase(":memory:");
    const { app } = createApp({ database });
    try {
      const { experience, release } = await bootstrap(app);
      const action = tripSubmit(release.id, "experience-request-1");
      const first = await request(app)
        .post(`/api/v1/experience-artifacts/${experience.id}/actions`)
        .send(action)
        .expect(201);

      expect(first.body.task).toMatchObject({
        mode: "workflow",
        releaseBundleId: release.id,
        controllerStatus: "waiting_for_approval",
        outcomeStatus: "pending"
      });
      expect(first.body.approvals).toEqual([
        expect.objectContaining({ status: "pending", taskId: first.body.task.id })
      ]);
      expect(database.list("task")).toHaveLength(1);
      expect(database.list("demo_calendar_event")).toHaveLength(0);

      const retry = await request(app)
        .post(`/api/v1/experience-artifacts/${experience.id}/actions`)
        .send(action)
        .expect(201);
      expect(retry.body.task.id).toBe(first.body.task.id);
      expect(database.list("task")).toHaveLength(1);
    } finally {
      database.close();
    }
  });

  it("rejects an undeclared action before persisting a task", async () => {
    const database = new MorphDatabase(":memory:");
    const { app } = createApp({ database });
    try {
      const { experience, release } = await bootstrap(app);
      const response = await request(app)
        .post(`/api/v1/experience-artifacts/${experience.id}/actions`)
        .send({ ...tripSubmit(release.id, "unknown-action"), actionId: "trip.delete" })
        .expect(400);

      expect(response.body.error.code).toBe("EXPERIENCE_ACTION_NOT_ALLOWED");
      expect(database.list("task")).toHaveLength(0);
      expect(database.list("experience_action_execution")).toHaveLength(0);
    } finally {
      database.close();
    }
  });

  it("rejects tampered HTML before serving or creating a task", async () => {
    const database = new MorphDatabase(":memory:");
    const { app } = createApp({ database });
    try {
      const { experience, release } = await bootstrap(app);
      const stored = database.get<ExperienceBundle>("experience_bundle", experience.bundleRef)!.data;
      database.put(
        "experience_bundle",
        stored.id,
        { ...stored, content: `${stored.content}\n<!-- tampered -->` },
        { status: "immutable" }
      );

      const served = await request(app)
        .get(`/api/v1/experience-artifacts/${experience.id}/bundle`)
        .expect(409);
      expect(served.body.error.code).toBe("EXPERIENCE_BUNDLE_INTEGRITY_INVALID");

      const action = await request(app)
        .post(`/api/v1/experience-artifacts/${experience.id}/actions`)
        .send(tripSubmit(release.id, "tampered-bundle"))
        .expect(409);
      expect(action.body.error.code).toBe("EXPERIENCE_BUNDLE_INTEGRITY_INVALID");
      expect(database.list("task")).toHaveLength(0);
    } finally {
      database.close();
    }
  });

  it("rejects a tampered artifact binding before creating a task", async () => {
    const database = new MorphDatabase(":memory:");
    const { app } = createApp({ database });
    try {
      const { experience, release } = await bootstrap(app);
      database.put(
        "experience_artifact",
        experience.id,
        { ...experience, runtimeSdkAbi: "tampered-abi" },
        { status: experience.status }
      );

      const response = await request(app)
        .post(`/api/v1/experience-artifacts/${experience.id}/actions`)
        .send(tripSubmit(release.id, "tampered-artifact"))
        .expect(409);
      expect(response.body.error.code).toBe("EXPERIENCE_ARTIFACT_INTEGRITY_INVALID");
      expect(database.list("task")).toHaveLength(0);
    } finally {
      database.close();
    }
  });
});

async function bootstrap(app: ReturnType<typeof createApp>["app"]): Promise<{
  experience: ExperienceArtifact;
  release: ReleaseBundle;
}> {
  const response = await request(app).post("/api/v1/demo/bootstrap").send({}).expect(200);
  return {
    experience: response.body.workflow.experienceArtifact as ExperienceArtifact,
    release: response.body.workflow.releaseBundle as ReleaseBundle
  };
}

function tripSubmit(releaseBundleId: string, requestId: string) {
  return {
    releaseBundleId,
    actionId: "trip.submit",
    requestId,
    payload: {
      goal: "Plan and schedule a controlled Seattle trip",
      input: {
        destination: "Seattle",
        startDate: "2026-08-15",
        endDate: "2026-08-16",
        budget: 600,
        interests: ["food", "views"],
        calendarName: "Personal",
        timezone: "America/Los_Angeles"
      },
      constraints: { maxBudget: 750 }
    }
  };
}

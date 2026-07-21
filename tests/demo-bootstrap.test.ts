import { describe, expect, it } from "vitest";
import { bootstrapMorphDemo } from "../src/core/demo/bootstrap.js";
import { MorphDatabase } from "../src/core/storage/database.js";
import type { ReleaseBundle, WorkflowProject } from "../src/shared/contracts.js";

describe("Morph golden-path bootstrap", () => {
  it("idempotently prepares verified capabilities and an active release bundle", () => {
    const database = new MorphDatabase(":memory:");
    try {
      const first = bootstrapMorphDemo(database);
      const second = bootstrapMorphDemo(database);
      const firstWorkflow = first.workflow as {
        project: WorkflowProject;
        releaseBundle: ReleaseBundle;
      };
      const secondWorkflow = second.workflow as {
        project: WorkflowProject;
        releaseBundle: ReleaseBundle;
      };

      expect(first.capabilities.registry.map((item) => item.definition.semanticId)).toEqual(
        expect.arrayContaining(["calendar.create_event", "calendar.get_event", "calendar.list_events"])
      );
      expect(firstWorkflow.project.status).toBe("published");
      expect(firstWorkflow.releaseBundle.status).toBe("active");
      expect(secondWorkflow.project.id).toBe(firstWorkflow.project.id);
      expect(database.list("release_bundle")).toHaveLength(2);
      expect(database.list<WorkflowProject>("workflow_project").map((item) => item.data.name)).toEqual(
        expect.arrayContaining(["Seattle Trip Planner", "GitHub Trend Analyst"])
      );
    } finally {
      database.close();
    }
  });
});

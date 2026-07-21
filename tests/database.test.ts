import { describe, expect, it } from "vitest";
import { MorphDatabase } from "../src/core/storage/database.js";

describe("MorphDatabase", () => {
  it("keeps entity updates and nested event appends atomic", () => {
    const database = new MorphDatabase(":memory:");
    try {
      database.transaction(() => {
        database.put("task", "task_1", { id: "task_1", status: "running" });
        database.appendEvent("task_1", "task.started", { nodeId: "prepare" });
      });

      expect(database.get<{ status: string }>("task", "task_1")?.data.status).toBe("running");
      expect(database.listEvents("task_1")).toHaveLength(1);
    } finally {
      database.close();
    }
  });

  it("rolls back both outer and nested writes on failure", () => {
    const database = new MorphDatabase(":memory:");
    try {
      expect(() =>
        database.transaction(() => {
          database.put("task", "task_1", { id: "task_1", status: "running" });
          database.appendEvent("task_1", "task.started", {});
          throw new Error("stop");
        })
      ).toThrow("stop");

      expect(database.get("task", "task_1")).toBeUndefined();
      expect(database.listEvents("task_1")).toHaveLength(0);
    } finally {
      database.close();
    }
  });
});

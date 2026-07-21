import { describe, expect, it, vi } from "vitest";
import {
  HttpMorphRuntimeClient,
  HttpMorphTrustedHostClient
} from "../src/runtime-sdk/client.js";

describe("frontend Runtime SDK boundary", () => {
  it("keeps approval mutation off the generated Experience client", () => {
    const client = new HttpMorphRuntimeClient({ fetch: vi.fn() as unknown as typeof fetch });
    expect("decideApproval" in client).toBe(false);
  });

  it("creates workflow tasks without exposing a direct capability invocation API", async () => {
    const fetcher = vi.fn(async () =>
      new Response(
        JSON.stringify({
          task: {
            id: "task_1",
            mode: "workflow",
            controllerStatus: "ready",
            outcomeStatus: "pending",
            input: {},
            context: {},
            contractId: "contract_1",
            contractRevision: 1,
            contractHash: "sha256:contract",
            approvalIds: [],
            createdAt: "2026-01-01T00:00:00.000Z",
            updatedAt: "2026-01-01T00:00:00.000Z"
          },
          approvals: []
        }),
        { status: 201, headers: { "content-type": "application/json" } }
      )
    );
    const client = new HttpMorphRuntimeClient({ baseUrl: "/api/v1", fetch: fetcher as typeof fetch });

    const view = await client.createWorkflowTask({
      releaseBundleId: "bundle_1",
      goal: "Plan a trip",
      input: { destination: "Seattle" }
    });

    expect(view.task.id).toBe("task_1");
    expect(fetcher).toHaveBeenCalledWith(
      "/api/v1/tasks",
      expect.objectContaining({ method: "POST", credentials: "same-origin" })
    );
    expect("invokeCapability" in client).toBe(false);
  });

  it("exposes approval decisions only through the trusted host client without a static credential", () => {
    const client = new HttpMorphTrustedHostClient({
      fetch: vi.fn() as unknown as typeof fetch
    });
    expect(typeof client.decideApproval).toBe("function");
  });

  it("automatically establishes and reuses an HttpOnly-backed session with CSRF", async () => {
    const taskView = {
      task: {
        id: "task_1",
        mode: "workflow",
        controllerStatus: "stopped",
        outcomeStatus: "verified",
        input: {},
        context: {},
        contractId: "contract_1",
        contractRevision: 1,
        contractHash: "sha256:contract",
        approvalIds: ["approval_1"],
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z"
      },
      approvals: []
    };
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const path = String(url);
      if (path.endsWith("/trusted-host/sessions")) {
        return jsonResponse({ csrfToken: "csrf-from-session", expiresAt: "2099-01-01T00:00:00.000Z" }, 201);
      }
      if (path.endsWith("/presence-challenges")) {
        expect(new Headers(init?.headers).get("x-morph-csrf")).toBe("csrf-from-session");
        return jsonResponse({ userPresenceToken: "presence-token" }, 201);
      }
      expect(new Headers(init?.headers).get("x-morph-csrf")).toBe("csrf-from-session");
      return jsonResponse(taskView, 200);
    });
    const client = new HttpMorphTrustedHostClient({
      baseUrl: "/api/v1",
      fetch: fetcher as typeof fetch
    });
    const approval = {
      id: "approval_1",
      snapshotId: "snapshot_1",
      snapshotHash: "sha256:snapshot",
      previewHash: "sha256:preview"
    };

    await client.decideApproval("task_1", approval, "approve");
    await client.decideApproval("task_1", approval, "reject");

    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith("/trusted-host/sessions"))).toHaveLength(1);
    expect(fetcher).toHaveBeenCalledWith(
      "/api/v1/trusted-host/sessions",
      expect.objectContaining({ method: "POST", credentials: "same-origin" })
    );
    for (const [, init] of fetcher.mock.calls) {
      expect(new Headers(init?.headers).has("x-morph-trusted-host-token")).toBe(false);
    }
  });
});

function jsonResponse(payload: unknown, status: number): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" }
  });
}

import { describe, expect, it, vi } from "vitest";
import {
  HttpMorphAgentClient,
  MorphAgentClientConfigurationError
} from "../src/agent-sdk/client.js";

describe("external Agent HTTP SDK", () => {
  it("uses bootstrap authorization only for creation, then caches the returned task token", async () => {
    const calls: Array<{ url: string; authorization: string | null }> = [];
    const createRequests: unknown[] = [];
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const authorization = new Headers(init?.headers).get("authorization");
      calls.push({ url: String(url), authorization });
      if (String(url).endsWith("/agent/tasks")) {
        createRequests.push(JSON.parse(String(init?.body)));
        return jsonResponse({
          taskId: "task_1",
          taskToken: "task-scoped-token",
          expiresAt: "2026-07-20T00:05:00.000Z"
        }, 201);
      }
      return jsonResponse({
        id: "contract_1",
        taskId: "task_1",
        revision: 1,
        mode: "agent",
        contractHash: "sha256:contract"
      });
    });
    const client = new HttpMorphAgentClient({
      baseUrl: "/api/v1/",
      bootstrapToken: "bootstrap-token",
      fetch: fetcher as typeof fetch
    });

    const created = await client.createTask({
      idempotencyKey: "create-trip-task-1",
      goal: "Plan a trip",
      capabilityAllowlist: ["calendar.event.create"]
    });
    await client.getContract(created.taskId);

    expect(calls).toEqual([
      { url: "/api/v1/agent/tasks", authorization: "Bearer bootstrap-token" },
      { url: "/api/v1/agent/tasks/task_1/contract", authorization: "Bearer task-scoped-token" }
    ]);
    expect(createRequests).toEqual([{
      idempotencyKey: "create-trip-task-1",
      goal: "Plan a trip",
      capabilityAllowlist: ["calendar.event.create"]
    }]);
  });

  it("uses the same cached task grant for decisions, event polling, and receipts", async () => {
    const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer resumed-task-token");
      return jsonResponse({ events: [] });
    });
    const client = new HttpMorphAgentClient({
      taskTokens: { task_7: "resumed-task-token" },
      fetch: fetcher as typeof fetch
    });

    await client.listEvents("task_7", "cursor/with space");

    expect(fetcher).toHaveBeenCalledWith(
      "/api/v1/agent/tasks/task_7/events?cursor=cursor%2Fwith%20space",
      expect.objectContaining({ headers: expect.objectContaining({ authorization: "Bearer resumed-task-token" }) })
    );
  });

  it("opens the trusted approval surface without transferring the task token into the URL", async () => {
    const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer surface-task-token");
      return jsonResponse({
        taskId: "task_surface",
        surface: "approval",
        status: "ready",
        url: "/runtime?taskId=task_surface"
      });
    });
    const client = new HttpMorphAgentClient({
      taskTokens: { task_surface: "surface-task-token" },
      fetch: fetcher as typeof fetch
    });

    const surface = await client.openTrustedSurface("task_surface");

    expect(surface.url).toBe("/runtime?taskId=task_surface");
    expect(surface.url).not.toContain("surface-task-token");
    expect(fetcher).toHaveBeenCalledWith(
      "/api/v1/agent/tasks/task_surface/trusted-surfaces/approval/open",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("refreshes an expired task token with bootstrap authorization and retries once", async () => {
    const calls: Array<{
      url: string;
      method: string;
      authorization: string | null;
    }> = [];
    const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const request = {
        url: String(url),
        method: init?.method ?? "GET",
        authorization: new Headers(init?.headers).get("authorization")
      };
      calls.push(request);

      if (calls.length === 1) {
        return jsonResponse({
          error: {
            code: "AgentTaskTokenExpired",
            message: "Agent task token expired"
          }
        }, 401);
      }
      if (request.url.endsWith("/token/refresh")) {
        return jsonResponse({
          taskId: "task_refresh",
          taskToken: "fresh-task-token",
          expiresAt: "2026-07-20T00:10:00.000Z"
        });
      }
      return jsonResponse({
        id: "contract_refresh",
        taskId: "task_refresh",
        revision: 1,
        mode: "agent",
        contractHash: "sha256:refreshed-contract"
      });
    });
    const client = new HttpMorphAgentClient({
      baseUrl: "/api/v1/",
      bootstrapToken: "bootstrap-token",
      taskTokens: { task_refresh: "expired-task-token" },
      fetch: fetcher as typeof fetch
    });

    await expect(client.getContract("task_refresh")).resolves.toEqual(
      expect.objectContaining({ taskId: "task_refresh" })
    );

    expect(calls).toEqual([
      {
        url: "/api/v1/agent/tasks/task_refresh/contract",
        method: "GET",
        authorization: "Bearer expired-task-token"
      },
      {
        url: "/api/v1/agent/tasks/task_refresh/token/refresh",
        method: "POST",
        authorization: "Bearer bootstrap-token"
      },
      {
        url: "/api/v1/agent/tasks/task_refresh/contract",
        method: "GET",
        authorization: "Bearer fresh-task-token"
      }
    ]);
  });

  it("fails locally rather than sending an unscoped request", async () => {
    const fetcher = vi.fn();
    const client = new HttpMorphAgentClient({ fetch: fetcher as unknown as typeof fetch });

    await expect(client.getContract("task_without_grant")).rejects.toBeInstanceOf(
      MorphAgentClientConfigurationError
    );
    expect(fetcher).not.toHaveBeenCalled();
  });
});

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" }
  });
}

import { Router, type NextFunction, type Request, type Response } from "express";
import { RuntimeError, TaskService, type ApprovalDecisionInput, type CreateWorkflowTaskInput } from "../../core/runtime/index.js";
import type { MorphDatabase } from "../../core/storage/database.js";
import {
  TrustedHostSessionError,
  TrustedHostSessionService
} from "../../core/trusted-host/index.js";
import type { ApiError } from "../../shared/contracts.js";

export function createTaskRouter(db: MorphDatabase, taskService?: TaskService): Router {
  const router = Router();
  const service = taskService ?? new TaskService(db);
  const trustedHostSessions = new TrustedHostSessionService(db);

  router.post("/trusted-host/sessions", (request, response, next) => {
    run(response, next, () => {
      const grant = trustedHostSessions.createSession(
        request.header("origin"),
        request.header("sec-fetch-site")
      );
      response.setHeader("Cache-Control", "no-store");
      response.setHeader("Set-Cookie", grant.cookie);
      response.status(201).json({ csrfToken: grant.csrfToken, expiresAt: grant.expiresAt });
    });
  });

  router.post("/tasks", (request, response, next) => {
    run(response, next, () => {
      const body = asRecord(request.body) as CreateWorkflowTaskInput;
      const result = service.createTask(body);
      response.status(201).json(result);
    });
  });

  router.get("/tasks", (_request, response, next) => {
    run(response, next, () => response.json({ tasks: service.listTasks() }));
  });

  router.get("/tasks/:taskId", (request, response, next) => {
    run(response, next, () => response.json(service.getTask(request.params.taskId)));
  });

  router.post("/tasks/:taskId/start", (request, response, next) => {
    run(response, next, () => response.json(service.startTask(request.params.taskId)));
  });

  router.get("/tasks/:taskId/events", (request, response, next) => {
    run(response, next, () => {
      const afterSequence = readCursor(request);
      response.json({ events: service.listEvents(request.params.taskId, afterSequence) });
    });
  });

  router.get("/tasks/:taskId/approvals", (request, response, next) => {
    run(response, next, () => response.json({ approvals: service.listApprovals(request.params.taskId) }));
  });

  router.post("/tasks/:taskId/approvals/:approvalId/presence-challenges", (request, response, next) => {
    run(response, next, () => {
      requireTrustedHost(request, trustedHostSessions);
      response.setHeader("Cache-Control", "no-store");
      response.status(201).json(
        service.issueApprovalPresenceChallenge(request.params.taskId, request.params.approvalId)
      );
    });
  });

  router.post("/tasks/:taskId/approvals/:approvalId/decide", (request, response, next) => {
    run(response, next, () => {
      requireTrustedHost(request, trustedHostSessions);
      const body = asRecord(request.body);
      if (body.decision !== "approve" && body.decision !== "reject") {
        throw new RuntimeError(400, "InvalidApprovalDecision", "decision must be approve or reject");
      }
      for (const field of ["snapshotId", "snapshotHash", "previewHash", "userPresenceToken"] as const) {
        if (typeof body[field] !== "string" || !body[field]) {
          throw new RuntimeError(400, "ApprovalBindingRequired", `${field} is required`);
        }
      }
      const decision: ApprovalDecisionInput = {
        decision: body.decision,
        snapshotId: body.snapshotId as string,
        snapshotHash: body.snapshotHash as string,
        previewHash: body.previewHash as string,
        userPresenceToken: body.userPresenceToken as string
      };
      response.json(service.decideApproval(request.params.taskId, request.params.approvalId, decision));
    });
  });

  router.get("/tasks/:taskId/receipts", (request, response, next) => {
    run(response, next, () => response.json({ receipts: service.listReceipts(request.params.taskId) }));
  });

  router.post("/tasks/:taskId/control/cancel", (request, response, next) => {
    run(response, next, () => response.json(service.cancelTask(request.params.taskId)));
  });

  return router;
}

function run(response: Response, next: NextFunction, operation: () => void): void {
  try {
    operation();
  } catch (error) {
    if (error instanceof RuntimeError || error instanceof TrustedHostSessionError) {
      const payload: ApiError = {
        error: {
          code: error.code,
          message: error.message,
          ...(error.details === undefined ? {} : { details: error.details })
        }
      };
      response.status(error.statusCode).json(payload);
      return;
    }
    next(error);
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function readNonNegativeInteger(request: Request, key: string): number {
  const value = request.query[key];
  if (value === undefined) return 0;
  const parsed = Number(Array.isArray(value) ? value[0] : value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new RuntimeError(400, "InvalidCursor", `${key} must be a non-negative integer`);
  }
  return parsed;
}

function readCursor(request: Request): number {
  if (request.query.afterSequence !== undefined) return readNonNegativeInteger(request, "afterSequence");
  return readNonNegativeInteger(request, "after");
}

function requireTrustedHost(request: Request, sessions: TrustedHostSessionService): void {
  sessions.authenticate({
    origin: request.header("origin"),
    secFetchSite: request.header("sec-fetch-site"),
    cookieHeader: request.header("cookie"),
    csrfToken: request.header("x-morph-csrf")
  });
}

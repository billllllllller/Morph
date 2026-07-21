import { Router, type NextFunction, type Response } from "express";
import {
  AgentRuntimeGateway,
  type AgentRuntimeGatewayOptions
} from "../../core/agent/index.js";
import type { MorphDatabase } from "../../core/storage/database.js";
import { RuntimeError } from "../../core/runtime/index.js";

const buildTimeNotConfigured = {
  error: {
    code: "AGENT_BUILD_TIME_ADAPTER_NOT_CONFIGURED",
    message: "No external build-time Coding Agent adapter is configured",
    details: {
      responsibility: "Connect the user's existing coding Agent; Morph does not host a model or planner",
      runtimeGateway: "The independent runtime proposal gateway may still be configured"
    }
  }
};

export function createAgentRouter(
  db: MorphDatabase,
  options: AgentRuntimeGatewayOptions = {}
): Router {
  const router = Router();
  const gateway = new AgentRuntimeGateway(db, options);

  router.get("/integrations/agent", (_request, response) => {
    response.json(gateway.describe());
  });

  // Build-time generation remains an adapter boundary. Runtime Agent support
  // below does not imply that Morph hosts a Coding Agent or applies patches.
  router.all("/factory/projects/:projectId/agent-runs", (_request, response) => {
    response.status(501).json(buildTimeNotConfigured);
  });
  router.all("/factory/agent-runs/:runId/events", (_request, response) => {
    response.status(501).json(buildTimeNotConfigured);
  });
  router.all("/factory/agent-runs/:runId/apply", (_request, response) => {
    response.status(501).json(buildTimeNotConfigured);
  });

  router.post("/agent/tasks", (request, response, next) => {
    run(response, next, () => {
      const result = gateway.createTask(request.header("authorization"), request.body);
      response.status(201).json(result);
    });
  });

  router.post("/agent/tasks/:taskId/token/refresh", (request, response, next) => {
    run(response, next, () => {
      response.status(201).json(
        gateway.refreshTaskToken(request.params.taskId, request.header("authorization"))
      );
    });
  });

  router.get("/agent/tasks/:taskId/contract", (request, response, next) => {
    run(response, next, () => {
      response.json(gateway.getContract(request.params.taskId, request.header("authorization")));
    });
  });

  router.get("/agent/tasks/:taskId/catalog", (request, response, next) => {
    run(response, next, () => {
      response.json(gateway.getCatalog(request.params.taskId, request.header("authorization")));
    });
  });

  router.get("/agent/tasks/:taskId/events", (request, response, next) => {
    run(response, next, () => {
      const rawCursor = request.query.cursor;
      if (rawCursor !== undefined && typeof rawCursor !== "string") {
        throw new RuntimeError(400, "AgentCursorInvalid", "Event cursor must be a single string");
      }
      response.json(
        gateway.listEvents(
          request.params.taskId,
          request.header("authorization"),
          rawCursor
        )
      );
    });
  });

  router.post("/agent/tasks/:taskId/decisions", (request, response, next) => {
    run(response, next, () => {
      response.status(202).json(
        gateway.submitDecision(
          request.params.taskId,
          request.header("authorization"),
          request.body
        )
      );
    });
  });

  router.post("/agent/tasks/:taskId/trusted-surfaces/:surface/open", (request, response, next) => {
    run(response, next, () => {
      response.json(
        gateway.openTrustedSurface(
          request.params.taskId,
          request.params.surface,
          request.header("authorization")
        )
      );
    });
  });

  router.get("/agent/tasks/:taskId/receipt", (request, response, next) => {
    run(response, next, () => {
      response.json(gateway.getReceipt(request.params.taskId, request.header("authorization")));
    });
  });

  return router;
}

function run(response: Response, next: NextFunction, operation: () => void): void {
  try {
    operation();
  } catch (error) {
    if (response.headersSent) return;
    next(error);
  }
}

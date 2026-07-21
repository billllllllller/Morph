import express, { type ErrorRequestHandler } from "express";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { ZodError } from "zod";
import type { AgentRuntimeGatewayOptions } from "../core/agent/index.js";
import { MorphDatabase } from "../core/storage/database.js";
import { TaskService } from "../core/runtime/task-service.js";
import { createAgentRouter } from "./routes/agent.js";
import { createCapabilityRouter } from "./routes/capabilities.js";
import { createDemoRouter } from "./routes/demo.js";
import { createExperienceRouter } from "./routes/experiences.js";
import { createTaskRouter } from "./routes/tasks.js";
import { createWorkflowRouter } from "./routes/workflows.js";

export interface CreateAppOptions {
  database?: MorphDatabase;
  serveWeb?: boolean;
  agent?: AgentRuntimeGatewayOptions;
  taskService?: TaskService;
}

export function createApp(options: CreateAppOptions = {}) {
  const app = express();
  const database = options.database ?? new MorphDatabase();
  const taskService =
    options.taskService ??
    options.agent?.taskService ??
    new TaskService(database, {
      ...(options.agent?.now ? { now: options.agent.now } : {}),
      ...(options.agent?.permitSecret ? { permitSecret: options.agent.permitSecret } : {})
    });

  app.disable("x-powered-by");
  app.use(express.json({ limit: "4mb" }));

  app.get("/healthz", (_request, response) => {
    response.json({ status: "ok", service: "morph-v1" });
  });

  const api = express.Router();
  api.use((_request, response, next) => {
    response.setHeader("Cache-Control", "no-store");
    next();
  });
  api.get("/health", (_request, response) => {
    response.json({ status: "ok", service: "morph-v1", apiVersion: "v1" });
  });
  api.get("/workspace-summary", (_request, response) => {
    response.json({
      workspace: { id: "demo", name: "Morph Lab", environment: "demo" },
      counts: {
        sources: database.list("capability_source").length,
        capabilities: database.list("capability_release", { status: "active" }).length,
        workflows: database.list("workflow_project").length,
        releases: database.list("release_bundle", { status: "active" }).length,
        tasks: database.list("task").length,
        verifiedReceipts: database.list("receipt", { status: "verified" }).length
      }
    });
  });

  api.use(createCapabilityRouter(database));
  api.use(createWorkflowRouter(database));
  api.use(createExperienceRouter(database, taskService));
  api.use(createTaskRouter(database, taskService));
  api.use(createAgentRouter(database, { ...options.agent, taskService }));
  api.use(createDemoRouter(database));
  app.use("/api/v1", api);

  app.use("/api", (_request, response) => {
    response.status(404).json({ error: { code: "API_ROUTE_NOT_FOUND", message: "API route was not found" } });
  });

  if (options.serveWeb ?? process.env.NODE_ENV === "production") {
    const webRoot = resolve("dist/web");
    if (existsSync(webRoot)) {
      app.use(express.static(webRoot, {
        index: false,
        setHeaders: (response, filePath) => {
          if (filePath.endsWith(".html")) setTrustedHostDocumentHeaders(response);
        }
      }));
      app.use((request, response, next) => {
        if ((request.method !== "GET" && request.method !== "HEAD") || request.path.startsWith("/api/")) {
          next();
          return;
        }
        setTrustedHostDocumentHeaders(response);
        response.sendFile(resolve(webRoot, "index.html"));
      });
    }
  }

  const errorHandler: ErrorRequestHandler = (error, _request, response, _next) => {
    if (error instanceof ZodError) {
      response.status(400).json({
        error: { code: "INVALID_REQUEST", message: "The request payload is invalid", details: error.issues }
      });
      return;
    }
    const statusCode = readNumericProperty(error, "statusCode") ?? readNumericProperty(error, "status") ?? 500;
    const code = readStringProperty(error, "code") ?? "INTERNAL_ERROR";
    const message = error instanceof Error ? error.message : "An unexpected error occurred";
    // Expected protocol outcomes such as an unconfigured optional integration
    // (503) or a reserved V1 decision kind (501) are client-visible states,
    // not server crashes. Keep stderr for genuinely unclassified failures.
    if (statusCode >= 500 && code === "INTERNAL_ERROR") console.error(error);
    response.status(statusCode).json({ error: { code, message } });
  };
  app.use(errorHandler);

  return { app, database };
}

function setTrustedHostDocumentHeaders(response: express.Response): void {
  response.set({
    "Content-Security-Policy": [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data:",
      "font-src 'self'",
      "connect-src 'self'",
      "frame-src 'self'",
      "frame-ancestors 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "object-src 'none'",
      "worker-src 'none'"
    ].join("; "),
    "X-Frame-Options": "DENY",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    "Cross-Origin-Opener-Policy": "same-origin"
  });
}

function readStringProperty(value: unknown, key: string): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const candidate = (value as Record<string, unknown>)[key];
  return typeof candidate === "string" ? candidate : undefined;
}

function readNumericProperty(value: unknown, key: string): number | undefined {
  if (!value || typeof value !== "object") return undefined;
  const candidate = (value as Record<string, unknown>)[key];
  return typeof candidate === "number" ? candidate : undefined;
}

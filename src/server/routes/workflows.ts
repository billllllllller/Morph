import { Router } from "express";
import { z } from "zod";
import type { MorphDatabase } from "../../core/storage/database.js";
import { WorkflowError, WorkflowService } from "../../core/workflow/service.js";

const projectSchema = z.object({
  name: z.string().min(1),
  brief: z.string().min(1)
});

const generationSchema = z.object({
  capabilitySemanticId: z.string().min(1).default("calendar.create_event"),
  instruction: z.string().max(2_000).optional()
});

export function createWorkflowRouter(db: MorphDatabase): Router {
  const router = Router();
  const service = new WorkflowService(db);

  router.get("/workflow-projects", (_request, response) => {
    response.json({ items: service.listProjects() });
  });

  router.post("/workflow-projects", (request, response, next) => {
    try {
      response.status(201).json(service.createProject(projectSchema.parse(request.body)));
    } catch (error) {
      next(error);
    }
  });

  router.get("/workflow-projects/:projectId", (request, response, next) => {
    try {
      response.json(flattenProjectArtifacts(service.getProjectArtifacts(request.params.projectId)));
    } catch (error) {
      next(error);
    }
  });

  router.post("/workflow-projects/:projectId/generate", (request, response, next) => {
    try {
      const body = generationSchema.parse(request.body ?? {});
      service.generate(request.params.projectId, body.capabilitySemanticId, body.instruction);
      response.status(201).json(flattenProjectArtifacts(service.getProjectArtifacts(request.params.projectId)));
    } catch (error) {
      next(error);
    }
  });

  router.post("/workflow-projects/:projectId/test", (request, response, next) => {
    try {
      response.status(201).json(service.test(request.params.projectId));
    } catch (error) {
      next(error);
    }
  });

  router.post("/workflow-projects/:projectId/publish", (request, response, next) => {
    try {
      service.publish(request.params.projectId);
      response.status(201).json(flattenProjectArtifacts(service.getProjectArtifacts(request.params.projectId)));
    } catch (error) {
      next(error);
    }
  });

  router.get("/release-bundles", (_request, response) => {
    response.json({ items: service.listReleaseBundles() });
  });

  router.get("/release-bundles/:bundleId", (request, response, next) => {
    try {
      response.json(service.getReleaseBundle(request.params.bundleId));
    } catch (error) {
      next(error);
    }
  });

  router.post("/release-bundles/:bundleId/disable", (request, response, next) => {
    try {
      response.json(service.disableReleaseBundle(request.params.bundleId));
    } catch (error) {
      next(error);
    }
  });

  router.use((error: unknown, _request: unknown, response: any, next: (error: unknown) => void) => {
    if (error instanceof WorkflowError) {
      response.status(error.statusCode).json({ error: { code: error.code, message: error.message } });
      return;
    }
    if (error instanceof z.ZodError) {
      response.status(400).json({ error: { code: "INVALID_REQUEST", message: "Invalid request", details: error.issues } });
      return;
    }
    next(error);
  });

  return router;
}

function flattenProjectArtifacts(artifacts: Record<string, unknown>): Record<string, unknown> {
  const project = artifacts.project;
  if (!project || typeof project !== "object") return artifacts;
  const { project: _project, workflow: _workflow, experience: _experience, ...rest } = artifacts;
  return { ...(project as Record<string, unknown>), ...rest };
}

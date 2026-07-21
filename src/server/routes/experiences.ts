import { Router } from "express";
import { z } from "zod";
import { EXPERIENCE_CSP } from "../../core/experience/bundle.js";
import { ExperienceService } from "../../core/experience/service.js";
import type { TaskService } from "../../core/runtime/task-service.js";
import type { MorphDatabase } from "../../core/storage/database.js";
import type { ExperienceActionRequest } from "../../shared/contracts.js";

const actionRequestSchema = z
  .object({
    releaseBundleId: z.string().min(1).max(200),
    actionId: z.string().min(1).max(200),
    requestId: z.string().min(1).max(200),
    payload: z
      .object({
        goal: z.string().trim().min(1).max(2_000),
        input: z.record(z.unknown()),
        constraints: z.record(z.unknown())
      })
      .strict()
  })
  .strict();

export function createExperienceRouter(db: MorphDatabase, taskService?: TaskService): Router {
  const router = Router();
  const service = new ExperienceService(db, taskService);

  router.get("/experience-artifacts/:artifactId/bundle", (request, response, next) => {
    try {
      const { bundle } = service.getBundle(request.params.artifactId);
      response.set({
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": EXPERIENCE_CSP,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "Cache-Control": "private, max-age=31536000, immutable",
        "Cross-Origin-Resource-Policy": "same-origin",
        "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
        "X-Morph-Content-Hash": bundle.contentHash,
        ETag: `"${bundle.contentHash}"`
      });
      response.status(200).send(bundle.content);
    } catch (error) {
      next(error);
    }
  });

  router.post("/experience-artifacts/:artifactId/actions", (request, response, next) => {
    try {
      const body = actionRequestSchema.parse(request.body) as ExperienceActionRequest;
      response.status(201).json(service.executeAction(request.params.artifactId, body));
    } catch (error) {
      next(error);
    }
  });

  return router;
}

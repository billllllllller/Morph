import { Router } from "express";
import { bootstrapMorphDemo } from "../../core/demo/bootstrap.js";
import type { MorphDatabase } from "../../core/storage/database.js";

export function createDemoRouter(db: MorphDatabase): Router {
  const router = Router();
  router.post("/demo/bootstrap", (_request, response, next) => {
    try {
      response.json(bootstrapMorphDemo(db));
    } catch (error) {
      next(error);
    }
  });
  return router;
}

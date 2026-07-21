import { Router, type ErrorRequestHandler, type Request, type RequestHandler } from "express";
import {
  CapabilityFactoryError,
  CapabilityFactoryService,
  seedDemoCalendarCapabilities,
  seedDemoGitHubDiscoveryCapabilities,
  seedDemoTripEssentialsCapabilities
} from "../../core/capability/index.js";
import type { MorphDatabase } from "../../core/storage/database.js";

type JsonRecord = Record<string, unknown>;

export function createCapabilityRouter(db: MorphDatabase): Router {
  const router = Router();
  const service = new CapabilityFactoryService(db);

  router.get(
    "/capability-sources",
    route((request, response) => {
      response.json({ items: service.listSources(workspaceId(request)) });
    })
  );

  router.post(
    "/capability-sources",
    route((request, response) => {
      const body = bodyRecord(request);
      const sourceType = body.sourceType;
      if (sourceType !== "openapi" && sourceType !== "har" && sourceType !== "manual") {
        throw new CapabilityFactoryError(400, "SOURCE_TYPE_INVALID", "sourceType must be openapi, har, or manual");
      }
      const source = service.createSource(
        {
          name: body.name as string,
          sourceType,
          rawContent: body.rawContent as string,
          authorizationBasis: body.authorizationBasis as string
        },
        workspaceId(request)
      );
      response.status(201).json({ source });
    })
  );

  router.get(
    "/capability-sources/:id",
    route((request, response) => {
      response.json({ source: service.getSource(pathParam(request, "id"), workspaceId(request)) });
    })
  );

  router.post(
    "/capability-sources/:id/sanitize",
    route((request, response) => {
      response.json({ source: service.sanitizeSource(pathParam(request, "id"), workspaceId(request)) });
    })
  );

  const generateHandler = route((request, response) => {
    const generation = service.generateSource(pathParam(request, "id"), workspaceId(request));
    response.status(201).json({ generation });
  });
  router.post("/capability-sources/:id/generate", generateHandler);
  // Compatibility with the V1 web client while /generate remains the canonical endpoint.
  router.post("/capability-sources/:id/generations", generateHandler);

  router.get(
    "/capability-generations/:id",
    route((request, response) => {
      response.json({ generation: service.getGeneration(pathParam(request, "id"), workspaceId(request)) });
    })
  );

  router.get(
    "/capability-definitions",
    route((request, response) => {
      response.json({ items: service.listDefinitions(workspaceId(request)) });
    })
  );
  router.get(
    "/capability-definitions/:id",
    route((request, response) => {
      response.json({ definition: service.getDefinition(pathParam(request, "id"), workspaceId(request)) });
    })
  );
  router.post(
    "/capability-definitions/:id/publish",
    route((request, response) => {
      response.json({ definition: service.publishDefinition(pathParam(request, "id"), workspaceId(request)) });
    })
  );

  router.get(
    "/capability-packages",
    route((request, response) => {
      response.json({ items: service.listPackages(workspaceId(request)) });
    })
  );
  router.get(
    "/capability-packages/:id",
    route((request, response) => {
      response.json({ package: service.getPackage(pathParam(request, "id"), workspaceId(request)) });
    })
  );

  const validateHandler = route((request, response) => {
    const result = service.validatePackage(pathParam(request, "id"), workspaceId(request));
    response.status(201).json({
      validationRun: result.run,
      run: result.run,
      ...(result.attestation ? { attestation: result.attestation } : {})
    });
  });
  router.post("/capability-packages/:id/validate", validateHandler);
  // Compatibility with the V1 web client while /validate remains the canonical endpoint.
  router.post("/capability-packages/:id/validation-runs", validateHandler);

  router.post(
    "/capability-packages/:id/publish",
    route((request, response) => {
      response.json({ package: service.publishPackage(pathParam(request, "id"), workspaceId(request)) });
    })
  );

  router.get(
    "/capability-validation-runs/:id",
    route((request, response) => {
      const validationRun = service.getValidationRun(pathParam(request, "id"), workspaceId(request));
      response.json({ validationRun, run: validationRun });
    })
  );

  router.post(
    "/capability-candidates/:id/review",
    route((request, response) => {
      response.json({ candidate: service.getDefinition(pathParam(request, "id"), workspaceId(request)), reviewed: true });
    })
  );
  router.post(
    "/capability-candidates/:id/build",
    route((request, response) => {
      const definitionId = pathParam(request, "id");
      const capabilityPackage = service
        .listPackages(workspaceId(request))
        .find((item) => item.definitionId === definitionId);
      if (!capabilityPackage) {
        throw new CapabilityFactoryError(
          404,
          "CAPABILITY_PACKAGE_NOT_FOUND",
          `No generated package implements definition ${definitionId}`
        );
      }
      response.json({ package: capabilityPackage });
    })
  );

  router.get(
    "/capability-releases",
    route((request, response) => {
      response.json({ items: service.listReleases(workspaceId(request)) });
    })
  );
  router.post(
    "/capability-releases",
    route((request, response) => {
      const body = bodyRecord(request);
      const release = service.createRelease(
        {
          definitionId: body.definitionId as string,
          packageId: body.packageId as string,
          ...(typeof body.attestationId === "string" ? { attestationId: body.attestationId } : {}),
          ...(typeof body.environment === "string" ? { environment: body.environment } : {}),
          ...(typeof body.scope === "string" ? { scope: body.scope } : {})
        },
        workspaceId(request)
      );
      response.status(201).json({ release });
    })
  );
  router.get(
    "/capability-releases/:id",
    route((request, response) => {
      response.json({ release: service.getRelease(pathParam(request, "id"), workspaceId(request)) });
    })
  );
  router.post(
    "/capability-releases/:id/activate",
    route((request, response) => {
      response.json({ release: service.activateRelease(pathParam(request, "id"), workspaceId(request)) });
    })
  );
  router.post(
    "/capability-releases/:id/pause",
    route((request, response) => {
      response.json({ release: service.pauseRelease(pathParam(request, "id"), workspaceId(request)) });
    })
  );
  router.post(
    "/capability-releases/:id/disable",
    route((request, response) => {
      response.json({ release: service.disableRelease(pathParam(request, "id"), workspaceId(request)) });
    })
  );

  router.get(
    "/capability-registry",
    route((request, response) => {
      const query = typeof request.query.q === "string" ? request.query.q : undefined;
      response.json({ items: service.listRegistry(workspaceId(request), query) });
    })
  );
  router.get(
    "/capability-registry/:id",
    route((request, response) => {
      const version = typeof request.query.version === "string" ? request.query.version : undefined;
      response.json({ entry: service.getRegistryEntry(pathParam(request, "id"), workspaceId(request), version) });
    })
  );

  router.post(
    "/demo/capabilities/bootstrap",
    route((request, response) => {
      const workspace = workspaceId(request);
      const calendar = seedDemoCalendarCapabilities(db, workspace);
      const trip = seedDemoTripEssentialsCapabilities(db, workspace);
      const github = seedDemoGitHubDiscoveryCapabilities(db, workspace);
      response.json({
        source: calendar.source,
        sources: [calendar.source, trip.source, github.source],
        definitions: [...calendar.definitions, ...trip.definitions, ...github.definitions],
        packages: [...calendar.packages, ...trip.packages, ...github.packages],
        releases: [...calendar.releases, ...trip.releases, ...github.releases],
        registry: github.registry
      });
    })
  );

  const capabilityErrorHandler: ErrorRequestHandler = (error, _request, response, next) => {
    if (!(error instanceof CapabilityFactoryError)) {
      next(error);
      return;
    }
    response.status(error.statusCode).json({
      error: {
        code: error.code,
        message: error.message,
        ...(error.details === undefined ? {} : { details: error.details })
      }
    });
  };
  router.use(capabilityErrorHandler);
  return router;
}

function route(handler: (request: Request, response: Parameters<RequestHandler>[1]) => void): RequestHandler {
  return (request, response, next) => {
    try {
      handler(request, response);
    } catch (error) {
      next(error);
    }
  };
}

function workspaceId(request: Request): string {
  const value = request.header("x-workspace-id")?.trim() || "demo";
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(value)) {
    throw new CapabilityFactoryError(400, "WORKSPACE_ID_INVALID", "x-workspace-id is invalid");
  }
  return value;
}

function pathParam(request: Request, name: string): string {
  const value = request.params[name];
  if (typeof value !== "string" || !value) {
    throw new CapabilityFactoryError(400, "PATH_PARAMETER_INVALID", `${name} path parameter is required`);
  }
  return value;
}

function bodyRecord(request: Request): JsonRecord {
  if (!request.body || typeof request.body !== "object" || Array.isArray(request.body)) {
    throw new CapabilityFactoryError(400, "INVALID_REQUEST", "A JSON object request body is required");
  }
  return request.body as JsonRecord;
}

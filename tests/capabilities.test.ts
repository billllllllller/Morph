import express, { type ErrorRequestHandler } from "express";
import request from "supertest";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CAPABILITY_ENTITY_KINDS,
  CapabilityFactoryService,
  DEMO_CALENDAR_OPENAPI
} from "../src/core/capability/index.js";
import { MorphDatabase } from "../src/core/storage/database.js";
import { createCapabilityRouter } from "../src/server/routes/capabilities.js";
import type { CapabilityPackage } from "../src/shared/contracts.js";

describe("Morph V1 Capability Factory", () => {
  let db: MorphDatabase;

  beforeEach(() => {
    db = new MorphDatabase(":memory:");
  });

  afterEach(() => {
    db.close();
  });

  it("persists, sanitizes, and deterministically generates OpenAPI capability candidates", async () => {
    const app = testApp(db);
    const rawContent = DEMO_CALENDAR_OPENAPI.replace(
      "paths:",
      "x-captured-authorization: 'Bearer definitely-not-a-real-token'\npaths:"
    );

    const created = await request(app).post("/api/v1/capability-sources").send({
      name: "Calendar contract",
      sourceType: "openapi",
      rawContent,
      authorizationBasis: "Provider-published contract"
    });
    expect(created.status).toBe(201);
    expect(created.body.source).toMatchObject({ name: "Calendar contract", status: "draft" });
    expect(created.body.source.rawContent).toContain("[REDACTED]");
    expect(created.body.source.rawContent).not.toContain("definitely-not-a-real-token");
    const sourceId = created.body.source.id as string;
    expect(db.get<{ rawContent: string }>("capability_source", sourceId)?.data.rawContent).not.toContain(
      "definitely-not-a-real-token"
    );

    const listed = await request(app).get("/api/v1/capability-sources");
    expect(listed.status).toBe(200);
    expect(listed.body.items).toHaveLength(1);

    const isolated = await request(app)
      .get(`/api/v1/capability-sources/${sourceId}`)
      .set("x-workspace-id", "another-workspace");
    expect(isolated.status).toBe(404);
    expect(isolated.body.error.code).toBe("CAPABILITY_ENTITY_NOT_FOUND");

    const sanitized = await request(app).post(`/api/v1/capability-sources/${sourceId}/sanitize`);
    expect(sanitized.status).toBe(200);
    expect(sanitized.body.source.status).toBe("sanitized");
    expect(sanitized.body.source.sanitizedContent).toContain("[REDACTED]");
    expect(sanitized.body.source.sanitizedContent).not.toContain("definitely-not-a-real-token");

    const firstGeneration = await request(app).post(`/api/v1/capability-sources/${sourceId}/generate`);
    expect(firstGeneration.status).toBe(201);
    expect(firstGeneration.body.generation.status).toBe("succeeded");
    expect(firstGeneration.body.generation.definition.semanticId).toBe("calendar.create_event");
    expect(firstGeneration.body.generation.definitions).toHaveLength(3);
    expect(firstGeneration.body.generation.packages).toHaveLength(3);
    expect(
      firstGeneration.body.generation.definitions.map((item: { semanticId: string }) => item.semanticId).sort()
    ).toEqual(["calendar.create_event", "calendar.get_event", "calendar.list_events"]);

    const secondGeneration = await request(app).post(`/api/v1/capability-sources/${sourceId}/generations`);
    expect(secondGeneration.status).toBe(201);
    expect(secondGeneration.body.generation.definitions.map((item: { id: string }) => item.id).sort()).toEqual(
      firstGeneration.body.generation.definitions.map((item: { id: string }) => item.id).sort()
    );
    expect(secondGeneration.body.generation.packages.map((item: { packageDigest: string }) => item.packageDigest).sort()).toEqual(
      firstGeneration.body.generation.packages.map((item: { packageDigest: string }) => item.packageDigest).sort()
    );

    const generationProjection = await request(app).get(
      `/api/v1/capability-generations/${firstGeneration.body.generation.id as string}`
    );
    expect(generationProjection.status).toBe(200);
    expect(generationProjection.body.generation.definitions).toHaveLength(3);
    expect(db.list(CAPABILITY_ENTITY_KINDS.definition)).toHaveLength(3);
    expect(db.list(CAPABILITY_ENTITY_KINDS.package)).toHaveLength(3);
    expect(db.list(CAPABILITY_ENTITY_KINDS.source)[0]?.status).toBe("generated");
  });

  it("redacts HAR and nested manual credentials before persistence or response", async () => {
    const app = testApp(db);
    const secrets = [
      "har-authorization-secret",
      "har-cookie-secret",
      "har-header-api-key-secret",
      "har-url-access-token-secret",
      "har-query-api-key-secret",
      "har-post-password-secret",
      "nested-client-secret"
    ];
    const rawContent = JSON.stringify({
      log: {
        entries: [
          {
            request: {
              url: `https://example.test/events?access_token=${secrets[3]}&page=1`,
              headers: [
                { name: "Authorization", value: `Bearer ${secrets[0]}` },
                { name: "Cookie", value: `session=${secrets[1]}` },
                { name: "X-Api-Key", value: secrets[2] },
                { name: "X-Trace-Id", value: "trace-value-is-not-secret" }
              ],
              queryString: [
                { name: "api_key", value: secrets[4] },
                { name: "page", value: "1" }
              ],
              postData: {
                params: [
                  { name: "password", value: secrets[5] },
                  { name: "label", value: "keep-this-value" }
                ],
                text: JSON.stringify({
                  credentials: { client_secret: secrets[6] },
                  displayName: "keep-this-name"
                })
              }
            }
          }
        ]
      }
    });

    const created = await request(app).post("/api/v1/capability-sources").send({
      name: "Sensitive HAR",
      sourceType: "har",
      rawContent,
      authorizationBasis: "User-authorized capture"
    });
    expect(created.status).toBe(201);

    const sourceId = created.body.source.id as string;
    const storedRaw = db.get<{ rawContent: string }>(CAPABILITY_ENTITY_KINDS.source, sourceId)?.data.rawContent;
    expect(storedRaw).toEqual(expect.any(String));
    for (const secret of secrets) {
      expect(JSON.stringify(created.body)).not.toContain(secret);
      expect(storedRaw).not.toContain(secret);
    }

    const parsedRaw = JSON.parse(storedRaw as string) as {
      log: { entries: Array<{ request: Record<string, any> }> };
    };
    const requestData = parsedRaw.log.entries[0]?.request;
    expect(requestData?.headers).toEqual([
      { name: "Authorization", value: "[REDACTED]" },
      { name: "Cookie", value: "[REDACTED]" },
      { name: "X-Api-Key", value: "[REDACTED]" },
      { name: "X-Trace-Id", value: "trace-value-is-not-secret" }
    ]);
    expect(requestData?.url).toBe("https://example.test/events?access_token=[REDACTED]&page=1");
    expect(requestData?.queryString).toEqual([
      { name: "api_key", value: "[REDACTED]" },
      { name: "page", value: "1" }
    ]);
    expect(requestData?.postData.params).toEqual([
      { name: "password", value: "[REDACTED]" },
      { name: "label", value: "keep-this-value" }
    ]);
    expect(JSON.parse(requestData?.postData.text as string)).toEqual({
      credentials: { client_secret: "[REDACTED]" },
      displayName: "keep-this-name"
    });

    const sanitized = await request(app).post(`/api/v1/capability-sources/${sourceId}/sanitize`);
    expect(sanitized.status).toBe(200);
    expect(sanitized.body.source.sanitizedContent).toContain("[REDACTED]");
    for (const secret of secrets) {
      expect(JSON.stringify(sanitized.body)).not.toContain(secret);
      expect(
        db.get<{ rawContent: string; sanitizedContent: string }>(CAPABILITY_ENTITY_KINDS.source, sourceId)?.data
      ).not.toEqual(expect.objectContaining({ rawContent: expect.stringContaining(secret) }));
      expect(
        db.get<{ rawContent: string; sanitizedContent: string }>(CAPABILITY_ENTITY_KINDS.source, sourceId)?.data
          .sanitizedContent
      ).not.toContain(secret);
    }

    const manualSecrets = ["manual-refresh-token-secret", "manual-url-password-secret"];
    const manual = await request(app).post("/api/v1/capability-sources").send({
      name: "Manual capture notes",
      sourceType: "manual",
      rawContent: JSON.stringify({
        connection: { nested: { refresh_token: manualSecrets[0] } },
        endpoint: `https://example.test/login?password=${manualSecrets[1]}`,
        note: "retain this note"
      }),
      authorizationBasis: "User supplied notes"
    });
    expect(manual.status).toBe(201);
    const storedManual = db.get<{ rawContent: string }>(
      CAPABILITY_ENTITY_KINDS.source,
      manual.body.source.id as string
    )?.data.rawContent;
    for (const secret of manualSecrets) {
      expect(JSON.stringify(manual.body)).not.toContain(secret);
      expect(storedManual).not.toContain(secret);
    }
    expect(storedManual).toContain("retain this note");
  });

  it("validates real package invariants, publishes artifacts, and enforces the release lifecycle", async () => {
    const app = testApp(db);
    const generation = await generateDemo(app);
    const createDefinition = generation.definitions.find(
      (item: { semanticId: string }) => item.semanticId === "calendar.create_event"
    );
    const createPackage = generation.packages.find(
      (item: { definitionId: string }) => item.definitionId === createDefinition.id
    );
    const getDefinition = generation.definitions.find(
      (item: { semanticId: string }) => item.semanticId === "calendar.get_event"
    );
    const getPackage = generation.packages.find(
      (item: { definitionId: string }) => item.definitionId === getDefinition.id
    );

    const prematurePublish = await request(app).post(
      `/api/v1/capability-definitions/${createDefinition.id as string}/publish`
    );
    expect(prematurePublish.status).toBe(409);
    expect(prematurePublish.body.error.code).toBe("DEFINITION_NOT_VALIDATED");

    const validation = await request(app).post(
      `/api/v1/capability-packages/${createPackage.id as string}/validate`
    );
    expect(validation.status).toBe(201);
    expect(validation.body.validationRun.status).toBe("passed");
    expect(validation.body.validationRun.checks.every((check: { status: string }) => check.status === "passed")).toBe(true);
    expect(validation.body.validationRun.attestationId).toBe(validation.body.attestation.id);
    expect(validation.body.attestation.packageDigest).toBe(createPackage.packageDigest);
    expect(validation.body.attestation.signature).toEqual(expect.any(String));

    const persistedRun = await request(app).get(
      `/api/v1/capability-validation-runs/${validation.body.validationRun.id as string}`
    );
    expect(persistedRun.body.validationRun.status).toBe("passed");

    const readbackValidation = await request(app).post(
      `/api/v1/capability-packages/${getPackage.id as string}/validate`
    );
    expect(readbackValidation.body.validationRun.status).toBe("passed");
    await request(app).post(`/api/v1/capability-definitions/${getDefinition.id as string}/publish`).expect(200);
    await request(app).post(`/api/v1/capability-packages/${getPackage.id as string}/publish`).expect(200);
    const readbackRelease = await request(app).post("/api/v1/capability-releases").send({
      definitionId: getDefinition.id,
      packageId: getPackage.id,
      attestationId: readbackValidation.body.attestation.id
    });
    await request(app)
      .post(`/api/v1/capability-releases/${readbackRelease.body.release.id as string}/activate`)
      .expect(200);

    const definitionPublished = await request(app).post(
      `/api/v1/capability-definitions/${createDefinition.id as string}/publish`
    );
    expect(definitionPublished.status).toBe(200);
    expect(definitionPublished.body.definition.status).toBe("published");

    const packagePublished = await request(app).post(
      `/api/v1/capability-packages/${createPackage.id as string}/publish`
    );
    expect(packagePublished.status).toBe(200);
    expect(packagePublished.body.package.status).toBe("published");

    const createdRelease = await request(app).post("/api/v1/capability-releases").send({
      definitionId: createDefinition.id,
      packageId: createPackage.id,
      attestationId: validation.body.attestation.id,
      environment: "demo",
      scope: "private"
    });
    expect(createdRelease.status).toBe(201);
    expect(createdRelease.body.release.status).toBe("paused");
    const releaseId = createdRelease.body.release.id as string;

    expect((await request(app).get("/api/v1/capability-registry?q=create")).body.items).toHaveLength(0);

    const activated = await request(app).post(`/api/v1/capability-releases/${releaseId}/activate`);
    expect(activated.body.release.status).toBe("active");

    const registry = await request(app).get("/api/v1/capability-registry?q=create");
    expect(registry.body.items).toHaveLength(1);
    expect(registry.body.items[0]).toMatchObject({
      health: "healthy",
      definition: { semanticId: "calendar.create_event", status: "published" },
      package: { status: "published" },
      release: { status: "active" }
    });

    const registryDetail = await request(app).get("/api/v1/capability-registry/calendar.create_event");
    expect(registryDetail.status).toBe(200);
    expect(registryDetail.body.entry.release.id).toBe(releaseId);

    const paused = await request(app).post(`/api/v1/capability-releases/${releaseId}/pause`);
    expect(paused.body.release.status).toBe("paused");
    expect((await request(app).get("/api/v1/capability-registry?q=create")).body.items).toHaveLength(0);

    expect((await request(app).post(`/api/v1/capability-releases/${releaseId}/activate`)).status).toBe(200);
    const disabled = await request(app).post(`/api/v1/capability-releases/${releaseId}/disable`);
    expect(disabled.body.release.status).toBe("disabled");
    expect((await request(app).get("/api/v1/capability-registry?q=create")).body.items).toHaveLength(0);

    const forbiddenReactivation = await request(app).post(`/api/v1/capability-releases/${releaseId}/activate`);
    expect(forbiddenReactivation.status).toBe(409);
    expect(forbiddenReactivation.body.error.code).toBe("RELEASE_DISABLED");
  });

  it("fails validation when a write candidate has no readback capability", async () => {
    const app = testApp(db);
    const minimalWriteOpenApi = `openapi: 3.0.3
info:
  title: Notes API
  version: 1.0.0
paths:
  /notes:
    post:
      operationId: createNote
      requestBody:
        required: true
        content:
          application/json:
            schema:
              type: object
              required: [title]
              properties:
                title: { type: string }
      responses:
        '201':
          description: Created
          content:
            application/json:
              schema:
                type: object
                properties:
                  id: { type: string }
`;
    const created = await request(app).post("/api/v1/capability-sources").send({
      name: "Notes",
      sourceType: "openapi",
      rawContent: minimalWriteOpenApi,
      authorizationBasis: "Test contract"
    });
    const generated = await request(app).post(
      `/api/v1/capability-sources/${created.body.source.id as string}/generate`
    );
    expect(generated.body.generation.definition.semanticId).toBe("notes.create_note");

    const validation = await request(app).post(
      `/api/v1/capability-packages/${generated.body.generation.package.id as string}/validation-runs`
    );
    expect(validation.status).toBe(201);
    expect(validation.body.validationRun.status).toBe("failed");
    expect(validation.body.validationRun.attestationId).toBeUndefined();
    expect(validation.body.attestation).toBeUndefined();
    expect(
      validation.body.validationRun.checks.find((check: { name: string }) => check.name === "verification.readback")
    ).toMatchObject({ status: "failed" });

    const publish = await request(app).post(
      `/api/v1/capability-definitions/${generated.body.generation.definition.id as string}/publish`
    );
    expect(publish.status).toBe(409);
  });

  it("detects a package whose persisted content no longer matches its digest", async () => {
    const app = testApp(db);
    const generation = await generateDemo(app);
    const original = generation.packages[0] as CapabilityPackage;
    const tampered: CapabilityPackage = {
      ...original,
      fixtures: { ...original.fixtures, injected: "changed after build" }
    };
    db.put(CAPABILITY_ENTITY_KINDS.package, tampered.id, tampered, { status: tampered.status });

    const validation = await request(app).post(`/api/v1/capability-packages/${tampered.id}/validate`);
    expect(validation.status).toBe(201);
    expect(validation.body.validationRun.status).toBe("failed");
    expect(
      validation.body.validationRun.checks.find((check: { name: string }) => check.name === "package.integrity")
    ).toMatchObject({ status: "failed" });
    expect(validation.body.attestation).toBeUndefined();
  });

  it("bootstraps the Calendar, Trip, and GitHub demo registry entries idempotently", async () => {
    const app = testApp(db);
    const first = await request(app).post("/api/v1/demo/capabilities/bootstrap");
    expect(first.status).toBe(200);
    expect(first.body.definitions).toHaveLength(8);
    expect(first.body.packages).toHaveLength(8);
    expect(first.body.releases).toHaveLength(8);
    expect(first.body.registry).toHaveLength(8);

    const second = await request(app).post("/api/v1/demo/capabilities/bootstrap");
    expect(second.status).toBe(200);
    expect(second.body.registry).toHaveLength(8);
    expect(db.list(CAPABILITY_ENTITY_KINDS.source)).toHaveLength(3);
    expect(db.list(CAPABILITY_ENTITY_KINDS.definition)).toHaveLength(8);
    expect(db.list(CAPABILITY_ENTITY_KINDS.package)).toHaveLength(8);
    expect(db.list(CAPABILITY_ENTITY_KINDS.release)).toHaveLength(8);

    const service = new CapabilityFactoryService(db);
    expect(service.listRegistry().map((entry) => entry.definition.semanticId).sort()).toEqual([
      "calendar.create_event",
      "calendar.get_event",
      "calendar.list_events",
      "github.get_repository",
      "github.search_repositories",
      "places.search",
      "routes.estimate",
      "weather.get_forecast"
    ]);
  });

  it("returns clear errors for unsupported or malformed sources", async () => {
    const app = testApp(db);
    const malformed = await request(app).post("/api/v1/capability-sources").send({
      name: "Broken",
      sourceType: "openapi",
      rawContent: "not: [valid",
      authorizationBasis: "Test"
    });
    const malformedId = malformed.body.source.id as string;
    const sanitize = await request(app).post(`/api/v1/capability-sources/${malformedId}/sanitize`);
    expect(sanitize.status).toBe(422);
    expect(sanitize.body.error.code).toBe("OPENAPI_PARSE_FAILED");

    const har = await request(app).post("/api/v1/capability-sources").send({
      name: "Observed traffic",
      sourceType: "har",
      rawContent: JSON.stringify({ log: { entries: [] } }),
      authorizationBasis: "User-authorized capture"
    });
    const generate = await request(app).post(`/api/v1/capability-sources/${har.body.source.id as string}/generate`);
    expect(generate.status).toBe(422);
    expect(generate.body.error.code).toBe("SOURCE_TYPE_NOT_GENERATABLE");

    const jsonSource = await request(app).post("/api/v1/capability-sources").send({
      name: "JSON status API",
      sourceType: "openapi",
      rawContent: JSON.stringify({
        openapi: "3.1.0",
        info: { title: "Status JSON API", version: "1.0.0" },
        paths: {
          "/status": {
            get: {
              operationId: "getStatus",
              responses: { "200": { description: "OK" } }
            }
          }
        }
      }),
      authorizationBasis: "Provider contract"
    });
    const jsonGeneration = await request(app).post(
      `/api/v1/capability-sources/${jsonSource.body.source.id as string}/generate`
    );
    expect(jsonGeneration.status).toBe(201);
    expect(jsonGeneration.body.generation.definition.semanticId).toBe("status_json.get_status");
  });
});

async function generateDemo(app: express.Express): Promise<{
  definitions: Array<Record<string, unknown>>;
  packages: Array<Record<string, unknown>>;
}> {
  const source = await request(app).post("/api/v1/capability-sources").send({
    name: "Demo calendar",
    sourceType: "openapi",
    rawContent: DEMO_CALENDAR_OPENAPI,
    authorizationBasis: "Morph demo contract"
  });
  expect(source.status).toBe(201);
  const generated = await request(app).post(
    `/api/v1/capability-sources/${source.body.source.id as string}/generate`
  );
  expect(generated.status).toBe(201);
  return generated.body.generation as {
    definitions: Array<Record<string, unknown>>;
    packages: Array<Record<string, unknown>>;
  };
}

function testApp(db: MorphDatabase): express.Express {
  const app = express();
  app.use(express.json({ limit: "4mb" }));
  app.use("/api/v1", createCapabilityRouter(db));
  const errorHandler: ErrorRequestHandler = (error, _request, response, _next) => {
    response.status(500).json({
      error: {
        code: "TEST_INTERNAL_ERROR",
        message: error instanceof Error ? error.message : String(error)
      }
    });
  };
  app.use(errorHandler);
  return app;
}

import type {
  CapabilityDefinition,
  CapabilityPackage,
  CapabilityRelease,
  CapabilitySource,
  RegistryEntry,
  ValidationAttestation,
  ValidationRun
} from "../../shared/contracts.js";
import { sha256, signHmac } from "../lib/hash.js";
import { createId } from "../lib/ids.js";
import type { MorphDatabase, StoredEntity } from "../storage/database.js";
import { CapabilityFactoryError } from "./errors.js";
import {
  capabilityPackageDigest,
  containsRawSecret,
  generateFromOpenApi,
  redactSourceContentForStorage,
  sanitizeSourceContent,
  schemaValidationIssues,
  type GeneratedCapabilityArtifacts
} from "./openapi.js";

export const CAPABILITY_ENTITY_KINDS = {
  source: "capability_source",
  definition: "capability_definition",
  package: "capability_package",
  validationRun: "validation_run",
  attestation: "validation_attestation",
  release: "capability_release"
} as const;

export interface CreateCapabilitySourceInput {
  name: string;
  sourceType: CapabilitySource["sourceType"];
  rawContent: string;
  authorizationBasis: string;
}

export interface CapabilityGenerationResult extends GeneratedCapabilityArtifacts {
  id: string;
  sourceId: string;
  status: "succeeded";
  candidate: CapabilityDefinition;
  definition: CapabilityDefinition;
  package: CapabilityPackage;
  diagnostics: Array<{ level: "info" | "warning"; message: string }>;
  createdAt: string;
}

export interface ValidationResult {
  run: ValidationRun;
  attestation?: ValidationAttestation;
}

export class CapabilityFactoryService {
  constructor(
    private readonly db: MorphDatabase,
    private readonly now: () => Date = () => new Date(),
    private readonly attestationSecret =
      process.env.MORPH_ATTESTATION_SECRET ?? "morph-v1-demo-attestation-secret"
  ) {}

  createSource(input: CreateCapabilitySourceInput, workspaceId = "demo"): CapabilitySource {
    const name = requiredText(input.name, "name");
    const rawContent = requiredText(input.rawContent, "rawContent", false);
    const authorizationBasis = requiredText(input.authorizationBasis, "authorizationBasis");
    if (!(["openapi", "har", "manual"] as const).includes(input.sourceType)) {
      throw new CapabilityFactoryError(400, "SOURCE_TYPE_INVALID", "sourceType must be openapi, har, or manual");
    }
    if (Buffer.byteLength(rawContent, "utf8") > 4 * 1024 * 1024) {
      throw new CapabilityFactoryError(413, "SOURCE_TOO_LARGE", "Capability source must be 4 MB or smaller");
    }

    const source: CapabilitySource = {
      id: createId("capsrc"),
      name,
      sourceType: input.sourceType,
      rawContent: redactSourceContentForStorage(rawContent),
      sanitizedContent: "",
      status: "draft",
      authorizationBasis,
      createdAt: this.now().toISOString()
    };
    this.db.put(CAPABILITY_ENTITY_KINDS.source, source.id, source, { status: source.status, workspaceId });
    this.db.appendEvent(`capability-source:${source.id}`, "capability_source.created", {
      sourceId: source.id,
      sourceType: source.sourceType,
      workspaceId
    });
    return source;
  }

  listSources(workspaceId = "demo"): CapabilitySource[] {
    return this.db
      .list<CapabilitySource>(CAPABILITY_ENTITY_KINDS.source, { workspaceId })
      .map((entity) => entity.data);
  }

  getSource(id: string, workspaceId = "demo"): CapabilitySource {
    return this.requireEntity<CapabilitySource>(CAPABILITY_ENTITY_KINDS.source, id, workspaceId).data;
  }

  sanitizeSource(id: string, workspaceId = "demo"): CapabilitySource {
    const source = this.getSource(id, workspaceId);
    if (source.status === "generated") return source;

    const sanitizedContent = sanitizeSourceContent(source);
    if (containsRawSecret(sanitizedContent)) {
      throw new CapabilityFactoryError(
        422,
        "SOURCE_SANITIZATION_FAILED",
        "The sanitized source still contains credential-like values"
      );
    }
    const sanitized: CapabilitySource = { ...source, sanitizedContent, status: "sanitized" };
    this.db.put(CAPABILITY_ENTITY_KINDS.source, id, sanitized, { status: sanitized.status, workspaceId });
    this.db.appendEvent(`capability-source:${id}`, "capability_source.sanitized", {
      sourceId: id,
      sanitizedDigest: sha256(sanitizedContent)
    });
    return sanitized;
  }

  generateSource(id: string, workspaceId = "demo"): CapabilityGenerationResult {
    let source = this.getSource(id, workspaceId);
    if (source.status === "draft") source = this.sanitizeSource(id, workspaceId);
    const generated = generateFromOpenApi(source);
    const persistedDefinitions: CapabilityDefinition[] = [];
    const persistedPackages: CapabilityPackage[] = [];

    this.db.transaction(() => {
      for (const definition of generated.definitions) {
        const existing = this.db.get<CapabilityDefinition>(CAPABILITY_ENTITY_KINDS.definition, definition.id);
        const persisted = existing && existing.workspaceId === workspaceId
          ? { ...definition, status: existing.data.status }
          : definition;
        this.db.put(CAPABILITY_ENTITY_KINDS.definition, persisted.id, persisted, {
          status: persisted.status,
          workspaceId
        });
        persistedDefinitions.push(persisted);
      }

      for (const capabilityPackage of generated.packages) {
        const existing = this.db.get<CapabilityPackage>(CAPABILITY_ENTITY_KINDS.package, capabilityPackage.id);
        const persisted = existing && existing.workspaceId === workspaceId && existing.data.packageDigest === capabilityPackage.packageDigest
          ? { ...capabilityPackage, status: existing.data.status }
          : capabilityPackage;
        this.db.put(CAPABILITY_ENTITY_KINDS.package, persisted.id, persisted, {
          status: persisted.status,
          workspaceId
        });
        persistedPackages.push(persisted);
      }

      source = { ...source, status: "generated" };
      this.db.put(CAPABILITY_ENTITY_KINDS.source, source.id, source, { status: source.status, workspaceId });
    });

    const primaryIndex = Math.max(
      0,
      persistedDefinitions.findIndex(
        (definition) => definition.risk === "reversible_write" || definition.risk === "irreversible_write"
      )
    );
    const definition = persistedDefinitions[primaryIndex] ?? persistedDefinitions[0];
    const capabilityPackage = persistedPackages.find((item) => item.definitionId === definition.id) ?? persistedPackages[0];
    const result: CapabilityGenerationResult = {
      id: generationId(source.id),
      sourceId: source.id,
      status: "succeeded",
      candidate: definition,
      definition,
      package: capabilityPackage,
      definitions: persistedDefinitions,
      packages: persistedPackages,
      diagnostics: [
        {
          level: "info",
          message: `Deterministically generated ${persistedDefinitions.length} capability candidate${persistedDefinitions.length === 1 ? "" : "s"}`
        }
      ],
      createdAt: source.createdAt
    };
    this.db.appendEvent(`capability-source:${id}`, "capability_source.generated", {
      generationId: result.id,
      definitionIds: persistedDefinitions.map((item) => item.id),
      packageIds: persistedPackages.map((item) => item.id)
    });
    return result;
  }

  getGeneration(id: string, workspaceId = "demo"): CapabilityGenerationResult {
    const source = this.listSources(workspaceId).find((item) => generationId(item.id) === id);
    if (!source || source.status !== "generated") {
      throw new CapabilityFactoryError(404, "CAPABILITY_GENERATION_NOT_FOUND", `Capability generation ${id} was not found`);
    }
    return this.generationProjection(source, workspaceId);
  }

  listDefinitions(workspaceId = "demo"): CapabilityDefinition[] {
    return this.db
      .list<CapabilityDefinition>(CAPABILITY_ENTITY_KINDS.definition, { workspaceId })
      .map((entity) => entity.data);
  }

  getDefinition(id: string, workspaceId = "demo"): CapabilityDefinition {
    return this.requireEntity<CapabilityDefinition>(CAPABILITY_ENTITY_KINDS.definition, id, workspaceId).data;
  }

  listPackages(workspaceId = "demo"): CapabilityPackage[] {
    return this.db
      .list<CapabilityPackage>(CAPABILITY_ENTITY_KINDS.package, { workspaceId })
      .map((entity) => entity.data);
  }

  getPackage(id: string, workspaceId = "demo"): CapabilityPackage {
    return this.requireEntity<CapabilityPackage>(CAPABILITY_ENTITY_KINDS.package, id, workspaceId).data;
  }

  validatePackage(id: string, workspaceId = "demo"): ValidationResult {
    const capabilityPackage = this.getPackage(id, workspaceId);
    if (capabilityPackage.status === "revoked") {
      throw new CapabilityFactoryError(409, "PACKAGE_REVOKED", "A revoked package cannot be validated");
    }
    const definition = this.getDefinition(capabilityPackage.definitionId, workspaceId);
    const source = this.getSource(definition.sourceId, workspaceId);
    const checks: ValidationRun["checks"] = [];
    const addCheck = (name: string, passed: boolean, detail: string) => {
      checks.push({ name, status: passed ? "passed" : "failed", detail });
    };

    const expectedDigest = capabilityPackageDigest(capabilityPackage);
    addCheck(
      "package.integrity",
      expectedDigest === capabilityPackage.packageDigest,
      expectedDigest === capabilityPackage.packageDigest
        ? `Package digest ${expectedDigest} matches the immutable content`
        : `Expected ${expectedDigest}, received ${capabilityPackage.packageDigest}`
    );

    const inputIssues = schemaValidationIssues(definition.inputSchema, "inputSchema");
    const outputIssues = schemaValidationIssues(definition.outputSchema, "outputSchema");
    addCheck(
      "contract.schemas",
      inputIssues.length === 0 && outputIssues.length === 0,
      inputIssues.length === 0 && outputIssues.length === 0
        ? "Input and output schemas are structurally valid"
        : [...inputIssues, ...outputIssues].join("; ")
    );

    const contractHashMatches = definition.contractHash === definitionContractHash(definition);
    addCheck(
      "contract.integrity",
      contractHashMatches,
      contractHashMatches ? `Contract hash ${definition.contractHash} matches` : "Contract hash does not match the definition"
    );

    const sourceReady = source.status === "generated" && Boolean(source.sanitizedContent);
    addCheck(
      "source.provenance",
      sourceReady,
      sourceReady ? `Generated from sanitized source ${source.id}` : "The linked source has not completed sanitization and generation"
    );

    const write = definition.risk === "reversible_write" || definition.risk === "irreversible_write";
    const approvalValid = write
      ? definition.approvalPolicy === "preview_and_confirm"
      : definition.approvalPolicy === "none";
    addCheck(
      "policy.approval",
      approvalValid,
      approvalValid ? `Approval policy matches ${definition.risk}` : `Approval policy is unsafe for ${definition.risk}`
    );

    const entryValid = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|TRACE)\s+\/\S*/.test(
      capabilityPackage.implementation.entry
    );
    const retryValid = definition.risk === "read"
      ? capabilityPackage.implementation.retryClass === "transient_read_only" && capabilityPackage.implementation.maxAttempts >= 1
      : capabilityPackage.implementation.retryClass === "never" && capabilityPackage.implementation.maxAttempts === 1;
    addCheck(
      "implementation.execution_policy",
      entryValid && retryValid,
      entryValid && retryValid
        ? `${capabilityPackage.implementation.entry}; retry policy is bounded`
        : "Implementation entry or retry policy is invalid"
    );

    const rawSecretFound = containsRawSecret({ definition, capabilityPackage });
    addCheck(
      "security.secret_scan",
      !rawSecretFound,
      rawSecretFound ? "Credential-like material exists in the package" : "No raw credential-like values found"
    );

    let verificationValid = true;
    let verificationDetail = `${definition.verification.strategy} is sufficient for a read capability`;
    if (write) {
      const readbackRef = definition.verification.capabilityRef
        ? parseCapabilityRef(definition.verification.capabilityRef)
        : undefined;
      const readbackDefinition = readbackRef
        ? this.listDefinitions(workspaceId).find(
            (item) =>
              item.semanticId === readbackRef.semanticId &&
              (!readbackRef.version || item.version === readbackRef.version) &&
              item.risk === "read"
          )
        : undefined;
      verificationValid = definition.verification.strategy === "read_after_write" && Boolean(readbackDefinition);
      verificationDetail = verificationValid
        ? `Readback resolves to ${readbackDefinition?.semanticId}@${readbackDefinition?.version}`
        : "Write capabilities require read_after_write and a generated read capability";
    }
    addCheck("verification.readback", verificationValid, verificationDetail);

    const fixtureOperation = readRecord(capabilityPackage.fixtures.operation);
    const fixtureValid =
      Boolean(fixtureOperation) &&
      typeof fixtureOperation?.method === "string" &&
      typeof fixtureOperation?.path === "string";
    addCheck(
      "fixtures.operation",
      fixtureValid,
      fixtureValid ? "Operation fixture has method and path" : "Operation fixture is incomplete"
    );

    const passed = checks.every((check) => check.status === "passed");
    const runId = createId("valrun");
    const run: ValidationRun = {
      id: runId,
      packageId: capabilityPackage.id,
      status: passed ? "passed" : "failed",
      checks,
      createdAt: this.now().toISOString()
    };

    let attestation: ValidationAttestation | undefined;
    if (passed) {
      const evidenceHash = sha256({
        packageDigest: capabilityPackage.packageDigest,
        definitionContractHash: definition.contractHash,
        checks
      });
      const unsigned = {
        packageId: capabilityPackage.id,
        packageDigest: capabilityPackage.packageDigest,
        validationRunId: run.id,
        result: "passed" as const,
        evidenceHash,
        createdAt: this.now().toISOString()
      };
      attestation = {
        id: createId("att"),
        ...unsigned,
        signature: signHmac(unsigned, this.attestationSecret)
      };
      run.attestationId = attestation.id;
    }

    this.db.transaction(() => {
      this.db.put(CAPABILITY_ENTITY_KINDS.validationRun, run.id, run, { status: run.status, workspaceId });
      if (attestation) {
        this.db.put(CAPABILITY_ENTITY_KINDS.attestation, attestation.id, attestation, {
          status: attestation.result,
          workspaceId
        });
        const validatedPackage: CapabilityPackage = {
          ...capabilityPackage,
          status: capabilityPackage.status === "published" ? "published" : "validated"
        };
        this.db.put(CAPABILITY_ENTITY_KINDS.package, validatedPackage.id, validatedPackage, {
          status: validatedPackage.status,
          workspaceId
        });
      }
    });
    this.db.appendEvent(`capability-package:${id}`, "capability_package.validated", {
      validationRunId: run.id,
      result: run.status,
      attestationId: attestation?.id
    });
    return { run, ...(attestation ? { attestation } : {}) };
  }

  getValidationRun(id: string, workspaceId = "demo"): ValidationRun {
    return this.requireEntity<ValidationRun>(CAPABILITY_ENTITY_KINDS.validationRun, id, workspaceId).data;
  }

  getAttestation(id: string, workspaceId = "demo"): ValidationAttestation {
    return this.requireEntity<ValidationAttestation>(CAPABILITY_ENTITY_KINDS.attestation, id, workspaceId).data;
  }

  publishDefinition(id: string, workspaceId = "demo"): CapabilityDefinition {
    const definition = this.getDefinition(id, workspaceId);
    if (definition.status === "published") return definition;
    if (definition.status === "deprecated") {
      throw new CapabilityFactoryError(409, "DEFINITION_DEPRECATED", "A deprecated definition cannot be published");
    }
    const validatedImplementation = this.listPackages(workspaceId).find(
      (item) => item.definitionId === id && (item.status === "validated" || item.status === "published")
    );
    if (!validatedImplementation) {
      throw new CapabilityFactoryError(
        409,
        "DEFINITION_NOT_VALIDATED",
        "Validate at least one implementation package before publishing the definition"
      );
    }
    const published: CapabilityDefinition = { ...definition, status: "published" };
    this.db.put(CAPABILITY_ENTITY_KINDS.definition, id, published, { status: published.status, workspaceId });
    this.db.appendEvent(`capability-definition:${id}`, "capability_definition.published", { definitionId: id });
    return published;
  }

  publishPackage(id: string, workspaceId = "demo"): CapabilityPackage {
    const capabilityPackage = this.getPackage(id, workspaceId);
    if (capabilityPackage.status === "published") return capabilityPackage;
    if (capabilityPackage.status === "revoked") {
      throw new CapabilityFactoryError(409, "PACKAGE_REVOKED", "A revoked package cannot be published");
    }
    if (capabilityPackage.status !== "validated") {
      throw new CapabilityFactoryError(409, "PACKAGE_NOT_VALIDATED", "Validate the package before publishing it");
    }
    const definition = this.getDefinition(capabilityPackage.definitionId, workspaceId);
    if (definition.status !== "published") {
      throw new CapabilityFactoryError(409, "DEFINITION_NOT_PUBLISHED", "Publish the definition before its package");
    }
    if (!this.latestValidAttestation(capabilityPackage, workspaceId)) {
      throw new CapabilityFactoryError(
        409,
        "PACKAGE_ATTESTATION_MISSING",
        "The package has no passing attestation for its current digest"
      );
    }
    const published: CapabilityPackage = { ...capabilityPackage, status: "published" };
    this.db.put(CAPABILITY_ENTITY_KINDS.package, id, published, { status: published.status, workspaceId });
    this.db.appendEvent(`capability-package:${id}`, "capability_package.published", { packageId: id });
    return published;
  }

  createRelease(
    input: { definitionId: string; packageId: string; attestationId?: string; environment?: string; scope?: string },
    workspaceId = "demo"
  ): CapabilityRelease {
    if (input.environment !== undefined && input.environment !== "demo") {
      throw new CapabilityFactoryError(400, "RELEASE_ENVIRONMENT_INVALID", "Morph V1 supports the demo environment");
    }
    if (input.scope !== undefined && input.scope !== "private") {
      throw new CapabilityFactoryError(400, "RELEASE_SCOPE_INVALID", "Morph V1 supports private releases");
    }
    const definition = this.getDefinition(requiredText(input.definitionId, "definitionId"), workspaceId);
    const capabilityPackage = this.getPackage(requiredText(input.packageId, "packageId"), workspaceId);
    if (definition.status !== "published" || capabilityPackage.status !== "published") {
      throw new CapabilityFactoryError(
        409,
        "RELEASE_ARTIFACTS_NOT_PUBLISHED",
        "Definition and package must both be published before creating a release"
      );
    }
    if (capabilityPackage.definitionId !== definition.id) {
      throw new CapabilityFactoryError(409, "RELEASE_ARTIFACT_MISMATCH", "Package does not implement the definition");
    }
    const attestation = input.attestationId
      ? this.getAttestation(input.attestationId, workspaceId)
      : this.latestValidAttestation(capabilityPackage, workspaceId);
    if (
      !attestation ||
      attestation.packageId !== capabilityPackage.id ||
      attestation.packageDigest !== capabilityPackage.packageDigest ||
      !this.attestationSignatureMatches(attestation)
    ) {
      throw new CapabilityFactoryError(
        409,
        "RELEASE_ATTESTATION_INVALID",
        "Release attestation does not validate the selected package digest"
      );
    }

    const release: CapabilityRelease = {
      id: createId("caprel"),
      definitionId: definition.id,
      packageId: capabilityPackage.id,
      attestationId: attestation.id,
      environment: "demo",
      scope: "private",
      status: "paused",
      createdAt: this.now().toISOString()
    };
    this.db.put(CAPABILITY_ENTITY_KINDS.release, release.id, release, { status: release.status, workspaceId });
    this.db.appendEvent(`capability-release:${release.id}`, "capability_release.created", {
      releaseId: release.id,
      definitionId: definition.id,
      packageId: capabilityPackage.id
    });
    return release;
  }

  listReleases(workspaceId = "demo"): CapabilityRelease[] {
    return this.db
      .list<CapabilityRelease>(CAPABILITY_ENTITY_KINDS.release, { workspaceId })
      .map((entity) => entity.data);
  }

  getRelease(id: string, workspaceId = "demo"): CapabilityRelease {
    return this.requireEntity<CapabilityRelease>(CAPABILITY_ENTITY_KINDS.release, id, workspaceId).data;
  }

  activateRelease(id: string, workspaceId = "demo"): CapabilityRelease {
    const release = this.getRelease(id, workspaceId);
    if (release.status === "disabled") {
      throw new CapabilityFactoryError(409, "RELEASE_DISABLED", "A disabled release cannot be reactivated");
    }
    const capabilityPackage = this.getPackage(release.packageId, workspaceId);
    const definition = this.getDefinition(release.definitionId, workspaceId);
    const attestation = this.getAttestation(release.attestationId, workspaceId);
    if (
      capabilityPackage.status !== "published" ||
      definition.status !== "published" ||
      attestation.packageDigest !== capabilityPackage.packageDigest
    ) {
      throw new CapabilityFactoryError(409, "RELEASE_NO_LONGER_ELIGIBLE", "Release artifacts are no longer eligible");
    }
    if (definition.risk === "reversible_write" || definition.risk === "irreversible_write") {
      const readbackRef = definition.verification.capabilityRef
        ? parseCapabilityRef(definition.verification.capabilityRef)
        : undefined;
      const activeReadback = readbackRef
        ? this.listRegistry(workspaceId).find(
            (entry) =>
              entry.definition.semanticId === readbackRef.semanticId &&
              (!readbackRef.version || entry.definition.version === readbackRef.version) &&
              entry.definition.risk === "read"
          )
        : undefined;
      if (!activeReadback) {
        throw new CapabilityFactoryError(
          409,
          "VERIFICATION_CAPABILITY_UNAVAILABLE",
          "Activate the declared readback capability before activating this write release",
          { capabilityRef: definition.verification.capabilityRef }
        );
      }
    }

    const active: CapabilityRelease = { ...release, status: "active" };
    this.db.transaction(() => {
      for (const other of this.db.list<CapabilityRelease>(CAPABILITY_ENTITY_KINDS.release, {
        workspaceId,
        status: "active"
      })) {
        if (
          other.data.id !== id &&
          other.data.definitionId === release.definitionId &&
          other.data.environment === release.environment &&
          other.data.scope === release.scope
        ) {
          const paused: CapabilityRelease = { ...other.data, status: "paused" };
          this.db.put(CAPABILITY_ENTITY_KINDS.release, paused.id, paused, { status: paused.status, workspaceId });
        }
      }
      this.db.put(CAPABILITY_ENTITY_KINDS.release, id, active, { status: active.status, workspaceId });
    });
    this.db.appendEvent(`capability-release:${id}`, "capability_release.activated", { releaseId: id });
    return active;
  }

  pauseRelease(id: string, workspaceId = "demo"): CapabilityRelease {
    const release = this.getRelease(id, workspaceId);
    if (release.status === "disabled") {
      throw new CapabilityFactoryError(409, "RELEASE_DISABLED", "A disabled release cannot be paused");
    }
    if (release.status === "paused") return release;
    const paused: CapabilityRelease = { ...release, status: "paused" };
    this.db.put(CAPABILITY_ENTITY_KINDS.release, id, paused, { status: paused.status, workspaceId });
    this.db.appendEvent(`capability-release:${id}`, "capability_release.paused", { releaseId: id });
    return paused;
  }

  disableRelease(id: string, workspaceId = "demo"): CapabilityRelease {
    const release = this.getRelease(id, workspaceId);
    if (release.status === "disabled") return release;
    const disabled: CapabilityRelease = { ...release, status: "disabled" };
    this.db.put(CAPABILITY_ENTITY_KINDS.release, id, disabled, { status: disabled.status, workspaceId });
    this.db.appendEvent(`capability-release:${id}`, "capability_release.disabled", { releaseId: id });
    return disabled;
  }

  listRegistry(workspaceId = "demo", query?: string): RegistryEntry[] {
    const normalizedQuery = query?.trim().toLowerCase();
    const activeEntries = this.db
      .list<CapabilityRelease>(CAPABILITY_ENTITY_KINDS.release, { workspaceId, status: "active" })
      .map((entity) => this.registryEntry(entity.data, workspaceId))
      .filter((entry): entry is RegistryEntry => Boolean(entry));
    return activeEntries
      .filter((entry) => {
        if (entry.definition.risk !== "reversible_write" && entry.definition.risk !== "irreversible_write") {
          return true;
        }
        const capabilityRef = entry.definition.verification.capabilityRef;
        if (!capabilityRef) return false;
        const readbackRef = parseCapabilityRef(capabilityRef);
        return activeEntries.some(
          (candidate) =>
            candidate.definition.risk === "read" &&
            candidate.definition.semanticId === readbackRef.semanticId &&
            (!readbackRef.version || candidate.definition.version === readbackRef.version)
        );
      })
      .filter((entry) => {
        if (!normalizedQuery) return true;
        return `${entry.definition.semanticId} ${entry.definition.name} ${entry.definition.description} ${entry.package.provider}`
          .toLowerCase()
          .includes(normalizedQuery);
      })
      .sort((left, right) => left.definition.semanticId.localeCompare(right.definition.semanticId));
  }

  getRegistryEntry(idOrSemanticId: string, workspaceId = "demo", version?: string): RegistryEntry {
    const candidates = this.listRegistry(workspaceId).filter(
      (entry) =>
        entry.definition.id === idOrSemanticId ||
        (entry.definition.semanticId === idOrSemanticId && (!version || entry.definition.version === version))
    );
    candidates.sort((left, right) => compareSemver(right.definition.version, left.definition.version));
    const entry = candidates[0];
    if (!entry) {
      throw new CapabilityFactoryError(
        404,
        "REGISTRY_ENTRY_NOT_FOUND",
        `Active registry entry ${idOrSemanticId}${version ? `@${version}` : ""} was not found`
      );
    }
    return entry;
  }

  private generationProjection(source: CapabilitySource, workspaceId: string): CapabilityGenerationResult {
    const definitions = this.listDefinitions(workspaceId).filter((item) => item.sourceId === source.id);
    const packages = this.listPackages(workspaceId).filter((item) =>
      definitions.some((definition) => definition.id === item.definitionId)
    );
    if (definitions.length === 0 || packages.length === 0) {
      throw new CapabilityFactoryError(
        409,
        "CAPABILITY_GENERATION_INCOMPLETE",
        `Generated source ${source.id} has no persisted candidate artifacts`
      );
    }
    const primaryIndex = Math.max(
      0,
      definitions.findIndex((definition) => definition.risk === "reversible_write" || definition.risk === "irreversible_write")
    );
    const definition = definitions[primaryIndex] ?? definitions[0];
    const capabilityPackage = packages.find((item) => item.definitionId === definition.id) ?? packages[0];
    return {
      id: generationId(source.id),
      sourceId: source.id,
      status: "succeeded",
      candidate: definition,
      definition,
      package: capabilityPackage,
      definitions,
      packages,
      diagnostics: [{ level: "info", message: `${definitions.length} persisted capability candidates` }],
      createdAt: source.createdAt
    };
  }

  private latestValidAttestation(
    capabilityPackage: CapabilityPackage,
    workspaceId: string
  ): ValidationAttestation | undefined {
    return this.db
      .list<ValidationAttestation>(CAPABILITY_ENTITY_KINDS.attestation, { workspaceId, status: "passed" })
      .map((entity) => entity.data)
      .find(
        (item) =>
          item.packageId === capabilityPackage.id &&
          item.packageDigest === capabilityPackage.packageDigest &&
          this.attestationSignatureMatches(item)
      );
  }

  private attestationSignatureMatches(attestation: ValidationAttestation): boolean {
    const unsigned = {
      packageId: attestation.packageId,
      packageDigest: attestation.packageDigest,
      validationRunId: attestation.validationRunId,
      result: attestation.result,
      evidenceHash: attestation.evidenceHash,
      createdAt: attestation.createdAt
    };
    return attestation.signature === signHmac(unsigned, this.attestationSecret);
  }

  private registryEntry(release: CapabilityRelease, workspaceId: string): RegistryEntry | undefined {
    const definition = this.db.get<CapabilityDefinition>(CAPABILITY_ENTITY_KINDS.definition, release.definitionId);
    const capabilityPackage = this.db.get<CapabilityPackage>(CAPABILITY_ENTITY_KINDS.package, release.packageId);
    if (
      !definition ||
      !capabilityPackage ||
      definition.workspaceId !== workspaceId ||
      capabilityPackage.workspaceId !== workspaceId ||
      definition.data.status !== "published" ||
      capabilityPackage.data.status !== "published"
    ) {
      return undefined;
    }
    return { definition: definition.data, package: capabilityPackage.data, release, health: "healthy" };
  }

  private requireEntity<T>(kind: string, id: string, workspaceId: string): StoredEntity<T> {
    const entity = this.db.get<T>(kind, id);
    if (!entity || entity.workspaceId !== workspaceId) {
      throw new CapabilityFactoryError(404, "CAPABILITY_ENTITY_NOT_FOUND", `${kind} ${id} was not found`);
    }
    return entity;
  }
}

export function generationId(sourceId: string): string {
  return `capgen_${sha256(sourceId).slice("sha256:".length, "sha256:".length + 20)}`;
}

function definitionContractHash(definition: CapabilityDefinition): string {
  return sha256({
    semanticId: definition.semanticId,
    version: definition.version,
    name: definition.name,
    description: definition.description,
    inputSchema: definition.inputSchema,
    outputSchema: definition.outputSchema,
    risk: definition.risk,
    approvalPolicy: definition.approvalPolicy,
    auth: definition.auth,
    verification: definition.verification,
    sourceId: definition.sourceId
  });
}

function requiredText(value: unknown, field: string, trim = true): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new CapabilityFactoryError(400, "INVALID_REQUEST", `${field} is required`);
  }
  return trim ? value.trim() : value;
}

function readRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function compareSemver(left: string, right: string): number {
  const leftParts = left.split(".").map((part) => Number.parseInt(part));
  const rightParts = right.split(".").map((part) => Number.parseInt(part));
  for (let index = 0; index < 3; index += 1) {
    const comparison = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (comparison !== 0) return comparison;
  }
  return left.localeCompare(right);
}

function parseCapabilityRef(value: string): { semanticId: string; version?: string } {
  const separator = value.lastIndexOf("@");
  if (separator <= 0) return { semanticId: value };
  return { semanticId: value.slice(0, separator), version: value.slice(separator + 1) };
}

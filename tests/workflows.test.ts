import { afterEach, describe, expect, it } from "vitest";
import { MorphDatabase } from "../src/core/storage/database.js";
import { sha256 } from "../src/core/lib/hash.js";
import { WorkflowService } from "../src/core/workflow/service.js";
import type {
  CapabilityDefinition,
  CapabilityPackage,
  CapabilityRelease,
  ExperienceArtifact,
  ExperienceBundle,
  InteractionContract,
  WorkflowPackage
} from "../src/shared/contracts.js";

describe("Workflow & Experience Factory", () => {
  const databases: MorphDatabase[] = [];

  afterEach(() => {
    for (const database of databases.splice(0)) database.close();
  });

  it("locks an active capability into matching workflow, interaction and experience artifacts", () => {
    const database = new MorphDatabase(":memory:");
    databases.push(database);
    seedCalendarCapability(database);
    const service = new WorkflowService(database);

    const project = service.createProject({
      name: "Trip calendar",
      brief: "Collect a trip event, preview it, ask for approval, create it, and verify the result."
    });
    const generated = service.generate(project.id);

    expect(generated.workflow.capabilityLock[0]?.semanticId).toBe("calendar.create_event");
    expect(generated.workflow.capabilityLock.map((item) => item.semanticId)).toContain("calendar.get_event");
    expect(generated.experience.workflowPackageHash).toBe(generated.workflow.packageHash);
    expect(generated.experience.interactionContractHash).toBe(generated.interactionContract.contractHash);
    const bundle = database.get<ExperienceBundle>(
      "experience_bundle",
      generated.experience.bundleRef
    )?.data;
    expect(bundle).toMatchObject({
      artifactId: generated.experience.id,
      mediaType: "text/html",
      contentHash: generated.experience.bundleContentHash
    });
    expect(bundle?.content).toContain("channel: \"morph-experience\"");
    expect(bundle?.content).toContain('actionId: "trip.submit"');
    expect(generated.workflow.nodes.map((node) => node.kind)).toEqual([
      "transform",
      "capability",
      "verification",
      "result"
    ]);
  });

  it("requires a passing test before publishing an immutable release bundle", () => {
    const database = new MorphDatabase(":memory:");
    databases.push(database);
    seedCalendarCapability(database);
    const service = new WorkflowService(database);
    const project = service.createProject({ name: "Verified event", brief: "Create and verify a calendar event" });
    const generated = service.generate(project.id);

    expect(() => service.publish(project.id)).toThrowError("A passing test run is required before publish");
    const testRun = service.test(project.id);
    expect(testRun.status).toBe("passed");
    expect(testRun.checks.filter((check) => check.name.endsWith("integrity"))).toEqual([
      expect.objectContaining({ name: "workflow.package_integrity", status: "passed" }),
      expect.objectContaining({ name: "interaction.contract_integrity", status: "passed" }),
      expect.objectContaining({ name: "experience.bundle_integrity", status: "passed" })
    ]);
    const release = service.publish(project.id);

    expect(release.status).toBe("active");
    expect(release.workflowPackageHash).toBe(generated.workflow.packageHash);
    expect(release.experienceArtifactHash).toBe(generated.experience.bundleHash);
    expect(service.getProject(project.id).status).toBe("published");
    const publishedExperience = database.get<ExperienceArtifact>(
      "experience_artifact",
      generated.experience.id
    )?.data;
    expect(publishedExperience?.status).toBe("published");
    expect(publishedExperience?.bundleHash).toBe(generated.experience.bundleHash);
  });

  it("fails closed when a workflow description is changed without updating packageHash", () => {
    const database = new MorphDatabase(":memory:");
    databases.push(database);
    seedCalendarCapability(database);
    const service = new WorkflowService(database);

    expectArtifactTamperRejected(
      database,
      service,
      ({ workflow }) => {
        database.put<WorkflowPackage>(
          "workflow_package",
          workflow.id,
          { ...workflow, description: "Tampered after generation" },
          { status: "generated" }
        );
      },
      "workflow.package_integrity",
      "Workflow package content no longer matches packageHash"
    );
  });

  it("fails closed when interaction content is changed without updating contractHash", () => {
    const database = new MorphDatabase(":memory:");
    databases.push(database);
    seedCalendarCapability(database);
    const service = new WorkflowService(database);

    expectArtifactTamperRejected(
      database,
      service,
      ({ interactionContract }) => {
        database.put<InteractionContract>(
          "interaction_contract",
          interactionContract.id,
          {
            ...interactionContract,
            trustedSlots: [...interactionContract.trustedSlots, "tampered-slot"]
          },
          { status: "compiled" }
        );
      },
      "interaction.contract_integrity",
      "Interaction contract content no longer matches contractHash"
    );
  });

  it("fails closed when experience content is changed without updating bundleHash", () => {
    const database = new MorphDatabase(":memory:");
    databases.push(database);
    seedCalendarCapability(database);
    const service = new WorkflowService(database);

    expectArtifactTamperRejected(
      database,
      service,
      ({ experience }) => {
        database.put<ExperienceArtifact>(
          "experience_artifact",
          experience.id,
          { ...experience, runtimeSdkAbi: "tampered-abi" },
          { status: experience.status }
        );
      },
      "experience.bundle_integrity",
      "Experience artifact or HTML content no longer matches its bound hash"
    );
  });
});

type GeneratedArtifacts = ReturnType<WorkflowService["generate"]>;

function expectArtifactTamperRejected(
  database: MorphDatabase,
  service: WorkflowService,
  tamper: (generated: GeneratedArtifacts) => void,
  failedCheckName: string,
  publishError: string
): void {
  const testedProject = service.createProject({
    name: `Test gate ${failedCheckName}`,
    brief: "Verify integrity before recording a passing test"
  });
  const testedArtifacts = service.generate(testedProject.id);
  tamper(testedArtifacts);

  const failedRun = service.test(testedProject.id);
  expect(failedRun.status).toBe("failed");
  expect(failedRun.checks).toContainEqual(
    expect.objectContaining({ name: failedCheckName, status: "failed" })
  );

  const publishProject = service.createProject({
    name: `Publish gate ${failedCheckName}`,
    brief: "Verify integrity again immediately before publishing"
  });
  const publishArtifacts = service.generate(publishProject.id);
  expect(service.test(publishProject.id).status).toBe("passed");
  tamper(publishArtifacts);

  expect(() => service.publish(publishProject.id)).toThrowError(publishError);

  expect(database.list("release_bundle")).toHaveLength(0);
  expect(service.getProject(publishProject.id).status).toBe("tested");
}

function seedCalendarCapability(database: MorphDatabase): void {
  const readDefinitionDraft = {
    id: "definition_calendar_get",
    semanticId: "calendar.get_event",
    version: "1.0.0",
    name: "Get calendar event",
    description: "Reads an event from the demo calendar",
    inputSchema: { type: "object" },
    outputSchema: { type: "object" },
    risk: "read" as const,
    approvalPolicy: "none" as const,
    auth: { connectionType: "demo", requiredScopes: ["calendar.read"] },
    verification: { strategy: "response_schema" },
    sourceId: "source_calendar",
    status: "published" as const
  };
  const readDefinition: CapabilityDefinition = {
    ...readDefinitionDraft,
    contractHash: sha256(readDefinitionDraft)
  };
  const readPackageDraft = {
    id: "package_calendar_get",
    version: "1.0.0",
    definitionId: readDefinition.id,
    provider: "demo-calendar",
    implementation: {
      id: "demo.calendar.get",
      kind: "demo" as const,
      entry: "demo-calendar:get-event",
      retryClass: "transient_read_only" as const,
      maxAttempts: 3
    },
    fixtures: {},
    status: "published" as const
  };
  const readPackage: CapabilityPackage = { ...readPackageDraft, packageDigest: sha256(readPackageDraft) };
  const readRelease: CapabilityRelease = {
    id: "release_calendar_get",
    definitionId: readDefinition.id,
    packageId: readPackage.id,
    attestationId: "attestation_calendar_get",
    environment: "demo",
    scope: "private",
    status: "active",
    createdAt: new Date().toISOString()
  };
  const definitionDraft = {
    id: "definition_calendar_create",
    semanticId: "calendar.create_event",
    version: "1.0.0",
    name: "Create calendar event",
    description: "Creates an event in the demo calendar",
    inputSchema: { type: "object" },
    outputSchema: { type: "object" },
    risk: "reversible_write" as const,
    approvalPolicy: "preview_and_confirm" as const,
    auth: { connectionType: "demo", requiredScopes: ["calendar.write"] },
    verification: { strategy: "read_after_write", capabilityRef: "calendar.get_event@1.0.0" },
    sourceId: "source_calendar",
    status: "published" as const
  };
  const definition: CapabilityDefinition = { ...definitionDraft, contractHash: sha256(definitionDraft) };
  const packageDraft = {
    id: "package_calendar_create",
    version: "1.0.0",
    definitionId: definition.id,
    provider: "demo-calendar",
    implementation: {
      id: "demo.calendar.create",
      kind: "demo" as const,
      entry: "demo-calendar:create-event",
      retryClass: "never" as const,
      maxAttempts: 1
    },
    fixtures: {},
    status: "published" as const
  };
  const capabilityPackage: CapabilityPackage = { ...packageDraft, packageDigest: sha256(packageDraft) };
  const release: CapabilityRelease = {
    id: "release_calendar_create",
    definitionId: definition.id,
    packageId: capabilityPackage.id,
    attestationId: "attestation_calendar_create",
    environment: "demo",
    scope: "private",
    status: "active",
    createdAt: new Date().toISOString()
  };

  database.put("capability_definition", definition.id, definition, { status: definition.status });
  database.put("capability_package", capabilityPackage.id, capabilityPackage, { status: capabilityPackage.status });
  database.put("capability_release", release.id, release, { status: release.status });
  database.put("capability_definition", readDefinition.id, readDefinition, { status: readDefinition.status });
  database.put("capability_package", readPackage.id, readPackage, { status: readPackage.status });
  database.put("capability_release", readRelease.id, readRelease, { status: readRelease.status });
}

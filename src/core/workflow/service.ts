import { createId } from "../lib/ids.js";
import { sha256 } from "../lib/hash.js";
import type { MorphDatabase } from "../storage/database.js";
import {
  experienceBundleContentHash,
  isSupportedExperienceBundle,
  MORPH_RUNTIME_SDK_ABI,
  renderTripExperienceBundle
} from "../experience/bundle.js";
import { renderGithubDiscoveryExperienceBundle } from "../experience/github-bundle.js";
import type {
  CapabilityDefinition,
  CapabilityPackage,
  CapabilityRelease,
  ExperienceArtifact,
  ExperienceBundle,
  InteractionContract,
  ReleaseBundle,
  WorkflowNode,
  WorkflowPackage,
  WorkflowProject
} from "../../shared/contracts.js";
import {
  experienceArtifactHash,
  interactionContractHash,
  workflowPackageHash
} from "./integrity.js";

export interface WorkflowTestRun {
  id: string;
  projectId: string;
  workflowPackageId: string;
  status: "passed" | "failed";
  checks: Array<{ name: string; status: "passed" | "failed"; detail: string }>;
  createdAt: string;
}

export interface WorkflowGenerationRun {
  id: string;
  projectId: string;
  provider: "local-deterministic" | "external-agent";
  externalRunId?: string;
  status: "completed" | "failed";
  runKind: "workflow_and_experience";
  contextHash: string;
  artifacts: string[];
  instruction?: string;
  summary?: string;
  createdAt: string;
}

interface LockedCapability {
  definition: CapabilityDefinition;
  package: CapabilityPackage;
  release: CapabilityRelease;
}

export interface GeneratedWorkflowArtifacts {
  project: WorkflowProject;
  workflow: WorkflowPackage;
  interactionContract: InteractionContract;
  experience: ExperienceArtifact;
  generationRun: WorkflowGenerationRun;
}

export class WorkflowService {
  constructor(private readonly db: MorphDatabase) {}

  listProjects(): WorkflowProject[] {
    return this.db.list<WorkflowProject>("workflow_project").map((item) => item.data);
  }

  getProject(id: string): WorkflowProject {
    return this.requireEntity<WorkflowProject>("workflow_project", id);
  }

  createProject(input: { name: string; brief: string }): WorkflowProject {
    const now = new Date().toISOString();
    const project: WorkflowProject = {
      id: createId("project"),
      name: input.name.trim(),
      brief: input.brief.trim(),
      status: "draft",
      createdAt: now,
      updatedAt: now
    };
    if (!project.name || !project.brief) throw new WorkflowError("INVALID_PROJECT", "Name and brief are required", 400);
    this.db.put("workflow_project", project.id, project, { status: project.status });
    return project;
  }

  generate(
    projectId: string,
    requestedSemanticId = "calendar.create_event",
    instruction?: string
  ): GeneratedWorkflowArtifacts {
    const project = this.getProject(projectId);
    const inferredSemanticId = requestedSemanticId === "calendar.create_event"
      && /github|repository|repositories/i.test(`${project.name} ${project.brief}`)
      ? "github.search_repositories"
      : requestedSemanticId;
    if (inferredSemanticId === "github.search_repositories") {
      return this.generateGithubDiscovery(project, instruction);
    }
    const locked = this.resolveCapability(inferredSemanticId);
    const verificationLocked = locked.definition.verification.capabilityRef
      ? this.resolveCapability(locked.definition.verification.capabilityRef)
      : undefined;
    const weatherLocked = this.tryResolveCapability("weather.get_forecast");
    const placesLocked = this.tryResolveCapability("places.search");
    const routeLocked = this.tryResolveCapability("routes.estimate");
    const tripReadCapabilities = [weatherLocked, placesLocked, routeLocked]
      .filter((capability): capability is LockedCapability => Boolean(capability));
    const now = new Date().toISOString();
    const workflowId = createId("workflow");
    const nodes: WorkflowNode[] = [
      ...(weatherLocked
        ? [{
            id: "read-weather",
            kind: "capability" as const,
            name: "Read the destination forecast",
            dependsOn: [],
            capabilityRef: `${weatherLocked.definition.semanticId}@${weatherLocked.definition.version}`,
            inputBindings: {
              destination: "input.destination",
              startDate: "input.startDate",
              endDate: "input.endDate"
            }
          }]
        : []),
      ...(placesLocked
        ? [{
            id: "find-places",
            kind: "capability" as const,
            name: "Find places matching the trip interests",
            dependsOn: [],
            capabilityRef: `${placesLocked.definition.semanticId}@${placesLocked.definition.version}`,
            inputBindings: {
              destination: "input.destination",
              interests: "input.interests",
              limit: "input.placeLimit"
            }
          }]
        : []),
      ...(routeLocked
        ? [
            {
              id: "build-route-query",
              kind: "transform" as const,
              name: "Prepare a bounded arrival route estimate",
              dependsOn: [],
              config: { operation: "build_trip_route_query" }
            },
            {
              id: "estimate-route",
              kind: "capability" as const,
              name: "Estimate the arrival route",
              dependsOn: ["build-route-query"],
              capabilityRef: `${routeLocked.definition.semanticId}@${routeLocked.definition.version}`,
              inputBindings: {
                origin: "nodes.build-route-query.output.origin",
                destination: "nodes.build-route-query.output.destination",
                mode: "nodes.build-route-query.output.mode"
              }
            }
          ]
        : []),
      {
        id: "prepare-event",
        kind: "transform",
        name: "Compile trip plan into a calendar event",
        dependsOn: [
          ...(weatherLocked ? ["read-weather"] : []),
          ...(placesLocked ? ["find-places"] : []),
          ...(routeLocked ? ["estimate-route"] : [])
        ],
        config: {
          operation: tripReadCapabilities.length ? "compose_trip_calendar_event" : "build_calendar_event",
          inputMode: "trip_or_calendar",
          output: ["title", "start", "end", "location", "notes"]
        }
      },
      {
        id: "create-event",
        kind: "capability",
        name: "Create calendar event",
        dependsOn: ["prepare-event"],
        capabilityRef: `${locked.definition.semanticId}@${locked.definition.version}`,
        inputBindings: {
          title: "nodes.prepare-event.output.title",
          start: "nodes.prepare-event.output.start",
          end: "nodes.prepare-event.output.end",
          location: "nodes.prepare-event.output.location",
          notes: "nodes.prepare-event.output.notes"
        }
      },
      {
        id: "verify-event",
        kind: "verification",
        name: "Verify calendar event",
        dependsOn: ["create-event"],
        config: { strategy: "read_after_write" }
      },
      {
        id: "result",
        kind: "result",
        name: "Show verified result",
        dependsOn: ["verify-event"]
      }
    ];

    const workflowDraft: Omit<WorkflowPackage, "packageHash"> = {
      id: workflowId,
      projectId,
      name: project.name,
      version: "1.0.0",
      description: instruction?.trim()
        ? `${project.brief}\n\nRevision instruction: ${instruction.trim()}`
        : project.brief,
      inputSchema: {
        type: "object",
        required: ["destination", "startDate", "endDate", "budget"],
        properties: {
          destination: { type: "string", minLength: 1 },
          startDate: { type: "string", format: "date" },
          endDate: { type: "string", format: "date" },
          budget: { type: "number", minimum: 0 },
          interests: { type: "array", items: { type: "string" } },
          placeLimit: { type: "integer", minimum: 1, maximum: 10 },
          arrivalOrigin: { type: "string" },
          mobilityMode: { type: "string", enum: ["walking", "transit", "driving"] },
          calendarName: { type: "string" },
          timezone: { type: "string" }
        }
      },
      outputSchema: {
        type: "object",
        required: ["eventId", "verificationStatus"],
        properties: {
          eventId: { type: "string" },
          verificationStatus: { const: "verified" }
        }
      },
      nodes,
      capabilityLock: [locked, ...(verificationLocked ? [verificationLocked] : []), ...tripReadCapabilities].map((capability) => ({
          semanticId: capability.definition.semanticId,
          definitionId: capability.definition.id,
          packageId: capability.package.id,
          releaseId: capability.release.id,
          contractHash: capability.definition.contractHash,
          packageDigest: capability.package.packageDigest
        })),
      successAssertions: ["calendar_event_matches_approved_input"]
    };
    const workflow: WorkflowPackage = {
      ...workflowDraft,
      packageHash: workflowPackageHash(workflowDraft)
    };

    const interactionDraft: Omit<InteractionContract, "contractHash"> = {
      id: createId("interaction"),
      workflowPackageHash: workflow.packageHash,
      views: {
        "trip.form": { schema: workflow.inputSchema },
        "task.progress": {
          schema: {
            type: "object",
            properties: {
              controllerStatus: { type: "string" },
              outcomeStatus: { type: "string" },
              currentNodeId: { type: "string" }
            }
          }
        }
      },
      actions: {
        "trip.submit": {
          inputSchema: workflow.inputSchema,
          allowedStates: ["ready"]
        }
      },
      trustedSlots: ["connection", "approval", "receipt"]
    };
    const interactionContract: InteractionContract = {
      ...interactionDraft,
      contractHash: interactionContractHash(interactionDraft)
    };

    const experienceId = createId("experience");
    const experienceBundle: ExperienceBundle = {
      id: createId("experience_bundle"),
      artifactId: experienceId,
      mediaType: "text/html",
      content: renderTripExperienceBundle(experienceId),
      contentHash: "",
      createdAt: now
    };
    experienceBundle.contentHash = experienceBundleContentHash(experienceBundle.content);
    const experienceDraft: Omit<ExperienceArtifact, "bundleHash"> = {
      id: experienceId,
      name: `${project.name} Experience`,
      version: "1.0.0",
      workflowPackageHash: workflow.packageHash,
      interactionContractHash: interactionContract.contractHash,
      runtimeSdkAbi: MORPH_RUNTIME_SDK_ABI,
      uiKind: "trip-planner",
      bundleRef: experienceBundle.id,
      bundleContentHash: experienceBundle.contentHash,
      status: "built"
    };
    const experience: ExperienceArtifact = {
      ...experienceDraft,
      bundleHash: experienceArtifactHash(experienceDraft)
    };

    const generationRun: WorkflowGenerationRun = {
      id: createId("generation"),
      projectId,
      provider: "local-deterministic",
      status: "completed",
      runKind: "workflow_and_experience",
      contextHash: sha256({
        project,
        instruction: instruction?.trim() || undefined,
        capabilities: workflow.capabilityLock.map((item) => ({
          semanticId: item.semanticId,
          contractHash: item.contractHash,
          packageDigest: item.packageDigest
        }))
      }),
      artifacts: [workflow.id, interactionContract.id, experience.id],
      ...(instruction?.trim() ? { instruction: instruction.trim() } : {}),
      summary: instruction?.trim()
        ? `Applied deterministic revision instruction: ${instruction.trim()}`
        : "Generated the deterministic V1 workflow and experience artifacts",
      createdAt: now
    };

    const updatedProject: WorkflowProject = {
      ...project,
      status: "generated",
      workflowPackageId: workflow.id,
      experienceArtifactId: experience.id,
      releaseBundleId: undefined,
      updatedAt: now
    };

    this.db.transaction(() => {
      this.db.put("workflow_package", workflow.id, workflow, { status: "generated" });
      this.db.put("interaction_contract", interactionContract.id, interactionContract, { status: "compiled" });
      this.db.put("experience_bundle", experienceBundle.id, experienceBundle, { status: "immutable" });
      this.db.put("experience_artifact", experience.id, experience, { status: experience.status });
      this.db.put("workflow_generation_run", generationRun.id, generationRun, { status: generationRun.status });
      this.db.put("workflow_project", project.id, updatedProject, { status: updatedProject.status });
    });

    return { project: updatedProject, workflow, interactionContract, experience, generationRun };
  }

  test(projectId: string): WorkflowTestRun {
    const project = this.getProject(projectId);
    if (!project.workflowPackageId) throw new WorkflowError("WORKFLOW_NOT_GENERATED", "Generate the project first", 409);
    const workflow = this.requireEntity<WorkflowPackage>("workflow_package", project.workflowPackageId);
    const experience = project.experienceArtifactId
      ? this.db.get<ExperienceArtifact>("experience_artifact", project.experienceArtifactId)?.data
      : undefined;
    const interaction = this.findInteractionContract(workflow, experience);
    const checks: WorkflowTestRun["checks"] = [];
    const workflowHashMatches = workflow.packageHash === workflowPackageHash(workflow);
    checks.push({
      name: "workflow.package_integrity",
      status: workflowHashMatches ? "passed" : "failed",
      detail: workflowHashMatches
        ? `Workflow package content matches ${workflow.packageHash}`
        : "Workflow package content no longer matches packageHash"
    });
    const interactionHashMatches =
      !!interaction && interaction.contractHash === interactionContractHash(interaction);
    checks.push({
      name: "interaction.contract_integrity",
      status: interactionHashMatches ? "passed" : "failed",
      detail: interactionHashMatches
        ? `Interaction contract content matches ${interaction.contractHash}`
        : interaction
          ? "Interaction contract content no longer matches contractHash"
          : "Interaction contract is missing"
    });
    const storedExperienceBundle = experience
      ? this.db.get<ExperienceBundle>("experience_bundle", experience.bundleRef)
      : undefined;
    const experienceBundle = storedExperienceBundle?.data;
    const experienceHashMatches =
      !!experience &&
      experience.bundleHash === experienceArtifactHash(experience) &&
      !!experienceBundle &&
      storedExperienceBundle?.status === "immutable" &&
      experienceBundle.artifactId === experience.id &&
      experienceBundle.mediaType === "text/html" &&
      experienceBundle.contentHash === experience.bundleContentHash &&
      experienceBundle.contentHash === experienceBundleContentHash(experienceBundle.content) &&
      isSupportedExperienceBundle(experienceBundle.content, experience.id, experience.uiKind);
    checks.push({
      name: "experience.bundle_integrity",
      status: experienceHashMatches ? "passed" : "failed",
      detail: experienceHashMatches
        ? `Experience artifact and HTML content match ${experience.bundleHash}`
        : experience
          ? "Experience artifact or HTML content no longer matches its bound hash"
          : "Experience artifact is missing"
    });
    const artifactBindingsMatch =
      !!interaction &&
      !!experience &&
      interaction.workflowPackageHash === workflow.packageHash &&
      experience.workflowPackageHash === workflow.packageHash &&
      experience.interactionContractHash === interaction.contractHash;
    checks.push({
      name: "artifact.bindings",
      status: artifactBindingsMatch ? "passed" : "failed",
      detail: artifactBindingsMatch
        ? "Workflow, interaction contract and experience hashes are mutually bound"
        : "Workflow, interaction contract and experience hashes do not match"
    });
    const nodeIds = new Set(workflow.nodes.map((node) => node.id));
    checks.push({
      name: "workflow.schema",
      status: workflow.nodes.length > 0 ? "passed" : "failed",
      detail: `${workflow.nodes.length} nodes compiled`
    });
    const invalidDependency = workflow.nodes.find((node) => node.dependsOn.some((dependency) => !nodeIds.has(dependency)));
    checks.push({
      name: "workflow.dependencies",
      status: invalidDependency ? "failed" : "passed",
      detail: invalidDependency ? `Missing dependency for ${invalidDependency.id}` : "All dependencies resolve"
    });
    const hasCycle = this.workflowHasCycle(workflow.nodes);
    checks.push({
      name: "workflow.acyclic",
      status: hasCycle ? "failed" : "passed",
      detail: hasCycle ? "Workflow graph contains a cycle" : "Workflow graph is acyclic"
    });
    const invalidLock = workflow.capabilityLock.find((item) => {
      const definition = this.db.get<CapabilityDefinition>("capability_definition", item.definitionId)?.data;
      const capabilityPackage = this.db.get<CapabilityPackage>("capability_package", item.packageId)?.data;
      const release = this.db.get<CapabilityRelease>("capability_release", item.releaseId)?.data;
      return (
        !definition ||
        !capabilityPackage ||
        !release ||
        definition.semanticId !== item.semanticId ||
        definition.contractHash !== item.contractHash ||
        capabilityPackage.definitionId !== definition.id ||
        capabilityPackage.packageDigest !== item.packageDigest ||
        release.definitionId !== definition.id ||
        release.packageId !== capabilityPackage.id ||
        release.status !== "active"
      );
    });
    checks.push({
      name: "capability.lock",
      status: workflow.capabilityLock.length > 0 && !invalidLock ? "passed" : "failed",
      detail:
        workflow.capabilityLock.length > 0 && !invalidLock
          ? `${workflow.capabilityLock.length} capability lock${workflow.capabilityLock.length === 1 ? " is" : "s are"} internally consistent`
          : `Capability lock ${invalidLock?.semanticId ?? "set"} is unavailable or inconsistent`
    });
    checks.push({
      name: "experience.states",
      status:
        (experience?.status === "built" || experience?.status === "published") && experienceBundle
          ? "passed"
          : "failed",
      detail:
        (experience?.status === "built" || experience?.status === "published") && experienceBundle
          ? "The self-contained Experience bundle exposes the ready-state trip form"
          : "A built Experience bundle is required"
    });
    const unverifiedWrite = workflow.nodes.find((node) => {
      if (node.kind !== "capability" || !node.capabilityRef) return false;
      const semanticId = node.capabilityRef.split("@")[0];
      const lock = workflow.capabilityLock.find((item) => item.semanticId === semanticId);
      const definition = lock
        ? this.db.get<CapabilityDefinition>("capability_definition", lock.definitionId)?.data
        : undefined;
      const writes = definition?.risk === "reversible_write" || definition?.risk === "irreversible_write";
      return writes && !workflow.nodes.some((candidate) => candidate.kind === "verification" && candidate.dependsOn.includes(node.id));
    });
    checks.push({
      name: "write.verification",
      status: unverifiedWrite ? "failed" : "passed",
      detail: unverifiedWrite
        ? `Write node ${unverifiedWrite.id} has no explicit verifier dependency`
        : "Every write node has an explicit readback verification path"
    });
    const status = checks.every((check) => check.status === "passed") ? "passed" : "failed";
    const run: WorkflowTestRun = {
      id: createId("workflow_test"),
      projectId,
      workflowPackageId: workflow.id,
      status,
      checks,
      createdAt: new Date().toISOString()
    };
    this.db.put("workflow_test_run", run.id, run, { status });
    const updated: WorkflowProject = {
      ...project,
      status: status === "passed" ? "tested" : "generated",
      updatedAt: new Date().toISOString()
    };
    this.db.put("workflow_project", project.id, updated, { status: updated.status });
    return run;
  }

  publish(projectId: string): ReleaseBundle {
    const project = this.getProject(projectId);
    if (project.status !== "tested" || !project.workflowPackageId || !project.experienceArtifactId) {
      throw new WorkflowError("PROJECT_NOT_TESTED", "A passing test run is required before publish", 409);
    }
    const workflow = this.requireEntity<WorkflowPackage>("workflow_package", project.workflowPackageId);
    const experience = this.requireEntity<ExperienceArtifact>("experience_artifact", project.experienceArtifactId);
    this.assertWorkflowPackageIntegrity(workflow);
    this.assertExperienceArtifactIntegrity(experience);
    const interaction = this.findInteractionContract(workflow, experience);
    if (!interaction) throw new WorkflowError("INTERACTION_CONTRACT_MISSING", "Interaction contract is missing", 500);
    this.assertInteractionContractIntegrity(interaction);
    if (
      experience.workflowPackageHash !== workflow.packageHash ||
      experience.interactionContractHash !== interaction.contractHash
    ) {
      throw new WorkflowError("ARTIFACT_HASH_MISMATCH", "Workflow and experience artifacts do not match", 409);
    }
    const createdAt = new Date().toISOString();
    const draft = {
      id: createId("bundle"),
      projectId,
      workflowPackageId: workflow.id,
      workflowPackageHash: workflow.packageHash,
      interactionContractId: interaction.id,
      interactionContractHash: interaction.contractHash,
      experienceArtifactId: experience.id,
      experienceArtifactHash: experience.bundleHash,
      runtimeSdkAbi: experience.runtimeSdkAbi,
      status: "active" as const,
      createdAt
    };
    const bundle: ReleaseBundle = { ...draft, releaseHash: sha256(draft) };
    const updatedProject: WorkflowProject = {
      ...project,
      status: "published",
      releaseBundleId: bundle.id,
      updatedAt: createdAt
    };
    this.db.transaction(() => {
      this.db.put("release_bundle", bundle.id, bundle, { status: bundle.status });
      this.db.put("experience_artifact", experience.id, { ...experience, status: "published" }, { status: "published" });
      this.db.put("workflow_project", project.id, updatedProject, { status: updatedProject.status });
    });
    return bundle;
  }

  listReleaseBundles(): ReleaseBundle[] {
    return this.db.list<ReleaseBundle>("release_bundle").map((item) => item.data);
  }

  getReleaseBundle(id: string): ReleaseBundle {
    return this.requireEntity<ReleaseBundle>("release_bundle", id);
  }

  disableReleaseBundle(id: string): ReleaseBundle {
    const bundle = this.getReleaseBundle(id);
    const updated: ReleaseBundle = { ...bundle, status: "disabled" };
    this.db.put("release_bundle", id, updated, { status: updated.status });
    return updated;
  }

  getProjectArtifacts(projectId: string): Record<string, unknown> {
    const project = this.getProject(projectId);
    const workflow = project.workflowPackageId
      ? this.db.get<WorkflowPackage>("workflow_package", project.workflowPackageId)?.data
      : undefined;
    const interactionContract = workflow
      ? this.findInteractionContract(
          workflow,
          project.experienceArtifactId
            ? this.db.get<ExperienceArtifact>("experience_artifact", project.experienceArtifactId)?.data
            : undefined
        )
      : undefined;
    const testRuns = this.db
      .list<WorkflowTestRun>("workflow_test_run")
      .map((item) => item.data)
      .filter((item) => item.projectId === projectId);
    const generationRuns = this.db
      .list<WorkflowGenerationRun>("workflow_generation_run")
      .map((item) => item.data)
      .filter((item) => item.projectId === projectId);
    return {
      project,
      workflow,
      workflowPackage: workflow,
      interactionContract,
      experience: project.experienceArtifactId
        ? this.db.get<ExperienceArtifact>("experience_artifact", project.experienceArtifactId)?.data
        : undefined,
      experienceArtifact: project.experienceArtifactId
        ? this.db.get<ExperienceArtifact>("experience_artifact", project.experienceArtifactId)?.data
        : undefined,
      releaseBundle: project.releaseBundleId
        ? this.db.get<ReleaseBundle>("release_bundle", project.releaseBundleId)?.data
        : undefined,
      testRun: testRuns.find((item) => item.workflowPackageId === workflow?.id),
      testRuns,
      generation: generationRuns[0],
      generationRuns
    };
  }

  private generateGithubDiscovery(
    project: WorkflowProject,
    instruction?: string
  ): GeneratedWorkflowArtifacts {
    const search = this.resolveCapability("github.search_repositories");
    const repositoryDetails = this.tryResolveCapability("github.get_repository");
    const lockedCapabilities = [search, ...(repositoryDetails ? [repositoryDetails] : [])];
    const now = new Date().toISOString();
    const workflowId = createId("workflow");
    const nodes: WorkflowNode[] = [
      {
        id: "build-query",
        kind: "transform",
        name: "Compile an explicit GitHub repository query",
        dependsOn: [],
        config: { operation: "build_github_query" }
      },
      {
        id: "search-repositories",
        kind: "capability",
        name: "Search public GitHub repositories",
        dependsOn: ["build-query"],
        capabilityRef: `${search.definition.semanticId}@${search.definition.version}`,
        inputBindings: {
          q: "nodes.build-query.output.q",
          sort: "nodes.build-query.output.sort",
          order: "nodes.build-query.output.order",
          per_page: "nodes.build-query.output.per_page"
        }
      },
      ...(repositoryDetails
        ? [
            {
              id: "select-top-repository",
              kind: "transform" as const,
              name: "Select the leading repository for a bounded metadata read",
              dependsOn: ["search-repositories"],
              config: { operation: "select_top_github_repository" }
            },
            {
              id: "get-top-repository",
              kind: "capability" as const,
              name: "Read the top repository metadata",
              dependsOn: ["select-top-repository"],
              capabilityRef: `${repositoryDetails.definition.semanticId}@${repositoryDetails.definition.version}`,
              inputBindings: {
                owner: "nodes.select-top-repository.output.owner",
                repo: "nodes.select-top-repository.output.repo"
              }
            }
          ]
        : []),
      {
        id: "analyze-repositories",
        kind: "transform",
        name: "Rank and explain the repository signals",
        dependsOn: ["search-repositories", ...(repositoryDetails ? ["get-top-repository"] : [])],
        config: {
          operation: "analyze_github_repositories",
          snapshotLabel: "Morph deterministic GitHub demo snapshot"
        }
      },
      {
        id: "result",
        kind: "result",
        name: "Show the evidence-backed repository analysis",
        dependsOn: ["analyze-repositories"]
      }
    ];
    const inputSchema: Record<string, unknown> = {
      type: "object",
      additionalProperties: false,
      required: ["topic", "lookbackDays", "limit"],
      properties: {
        topic: { type: "string", minLength: 1 },
        language: { type: "string" },
        lookbackDays: { type: "number", minimum: 1, maximum: 365 },
        limit: { type: "number", minimum: 1, maximum: 10 }
      }
    };
    const workflowDraft: Omit<WorkflowPackage, "packageHash"> = {
      id: workflowId,
      projectId: project.id,
      name: project.name,
      version: "1.0.0",
      description: instruction?.trim()
        ? `${project.brief}\n\nRevision instruction: ${instruction.trim()}`
        : project.brief,
      inputSchema,
      outputSchema: {
        type: "object",
        required: ["repositories", "analysis", "snapshot"],
        properties: {
          repositories: { type: "array" },
          analysis: { type: "string" },
          snapshot: { type: "object" }
        }
      },
      nodes,
      capabilityLock: lockedCapabilities.map((capability) => ({
        semanticId: capability.definition.semanticId,
        definitionId: capability.definition.id,
        packageId: capability.package.id,
        releaseId: capability.release.id,
        contractHash: capability.definition.contractHash,
        packageDigest: capability.package.packageDigest
      })),
      successAssertions: ["repository_search_completed", "analysis_is_bound_to_read_results"]
    };
    const workflow: WorkflowPackage = {
      ...workflowDraft,
      packageHash: workflowPackageHash(workflowDraft)
    };
    const interactionDraft: Omit<InteractionContract, "contractHash"> = {
      id: createId("interaction"),
      workflowPackageHash: workflow.packageHash,
      views: {
        "github.discovery.form": { schema: workflow.inputSchema },
        "github.discovery.result": { schema: workflow.outputSchema },
        "task.progress": {
          schema: {
            type: "object",
            properties: {
              controllerStatus: { type: "string" },
              outcomeStatus: { type: "string" },
              currentNodeId: { type: "string" }
            }
          }
        }
      },
      actions: {
        "github.discover": {
          inputSchema: workflow.inputSchema,
          allowedStates: ["ready"]
        }
      },
      trustedSlots: ["connection", "receipt"]
    };
    const interactionContract: InteractionContract = {
      ...interactionDraft,
      contractHash: interactionContractHash(interactionDraft)
    };
    const experienceId = createId("experience");
    const experienceBundle: ExperienceBundle = {
      id: createId("experience_bundle"),
      artifactId: experienceId,
      mediaType: "text/html",
      content: renderGithubDiscoveryExperienceBundle(experienceId),
      contentHash: "",
      createdAt: now
    };
    experienceBundle.contentHash = experienceBundleContentHash(experienceBundle.content);
    const experienceDraft: Omit<ExperienceArtifact, "bundleHash"> = {
      id: experienceId,
      name: `${project.name} Experience`,
      version: "1.0.0",
      workflowPackageHash: workflow.packageHash,
      interactionContractHash: interactionContract.contractHash,
      runtimeSdkAbi: MORPH_RUNTIME_SDK_ABI,
      uiKind: "generic-workflow",
      bundleRef: experienceBundle.id,
      bundleContentHash: experienceBundle.contentHash,
      status: "built"
    };
    const experience: ExperienceArtifact = {
      ...experienceDraft,
      bundleHash: experienceArtifactHash(experienceDraft)
    };
    const generationRun: WorkflowGenerationRun = {
      id: createId("generation"),
      projectId: project.id,
      provider: "local-deterministic",
      status: "completed",
      runKind: "workflow_and_experience",
      contextHash: sha256({
        project,
        instruction: instruction?.trim() || undefined,
        template: "github-discovery",
        capabilities: workflow.capabilityLock.map((item) => ({
          semanticId: item.semanticId,
          contractHash: item.contractHash,
          packageDigest: item.packageDigest
        }))
      }),
      artifacts: [workflow.id, interactionContract.id, experience.id],
      ...(instruction?.trim() ? { instruction: instruction.trim() } : {}),
      summary: "Generated a deterministic GitHub discovery workflow and ranked-result Experience",
      createdAt: now
    };
    const updatedProject: WorkflowProject = {
      ...project,
      status: "generated",
      workflowPackageId: workflow.id,
      experienceArtifactId: experience.id,
      releaseBundleId: undefined,
      updatedAt: now
    };
    this.db.transaction(() => {
      this.db.put("workflow_package", workflow.id, workflow, { status: "generated" });
      this.db.put("interaction_contract", interactionContract.id, interactionContract, { status: "compiled" });
      this.db.put("experience_bundle", experienceBundle.id, experienceBundle, { status: "immutable" });
      this.db.put("experience_artifact", experience.id, experience, { status: experience.status });
      this.db.put("workflow_generation_run", generationRun.id, generationRun, { status: generationRun.status });
      this.db.put("workflow_project", project.id, updatedProject, { status: updatedProject.status });
    });
    return { project: updatedProject, workflow, interactionContract, experience, generationRun };
  }

  private tryResolveCapability(reference: string): LockedCapability | undefined {
    try {
      return this.resolveCapability(reference);
    } catch (error) {
      if (error instanceof WorkflowError && error.code === "CAPABILITY_UNAVAILABLE") return undefined;
      throw error;
    }
  }

  private resolveCapability(reference: string): LockedCapability {
    const separator = reference.lastIndexOf("@");
    const semanticId = separator > 0 ? reference.slice(0, separator) : reference;
    const requestedVersion = separator > 0 ? reference.slice(separator + 1) : undefined;
    const releases = this.db
      .list<CapabilityRelease>("capability_release", { status: "active" })
      .map((item) => item.data);
    for (const release of releases) {
      const definition = this.db.get<CapabilityDefinition>("capability_definition", release.definitionId)?.data;
      const pkg = this.db.get<CapabilityPackage>("capability_package", release.packageId)?.data;
      if (
        definition?.semanticId === semanticId &&
        (!requestedVersion || definition.version === requestedVersion) &&
        pkg
      ) {
        return { definition, package: pkg, release };
      }
    }
    throw new WorkflowError(
      "CAPABILITY_UNAVAILABLE",
      `No active private release found for ${reference}. Publish the capability first.`,
      409
    );
  }

  private findInteractionContract(
    workflow: WorkflowPackage,
    experience?: ExperienceArtifact
  ): InteractionContract | undefined {
    const interactions = this.db.list<InteractionContract>("interaction_contract").map((item) => item.data);
    return (
      interactions.find((item) => item.contractHash === experience?.interactionContractHash) ??
      interactions.find((item) => item.workflowPackageHash === workflow.packageHash)
    );
  }

  private assertWorkflowPackageIntegrity(workflow: WorkflowPackage): void {
    if (workflow.packageHash !== workflowPackageHash(workflow)) {
      throw new WorkflowError(
        "WORKFLOW_PACKAGE_INTEGRITY_INVALID",
        "Workflow package content no longer matches packageHash",
        409
      );
    }
  }

  private assertInteractionContractIntegrity(interaction: InteractionContract): void {
    if (interaction.contractHash !== interactionContractHash(interaction)) {
      throw new WorkflowError(
        "INTERACTION_CONTRACT_INTEGRITY_INVALID",
        "Interaction contract content no longer matches contractHash",
        409
      );
    }
  }

  private assertExperienceArtifactIntegrity(experience: ExperienceArtifact): void {
    const storedBundle = this.db.get<ExperienceBundle>("experience_bundle", experience.bundleRef);
    const bundle = storedBundle?.data;
    if (
      experience.bundleHash !== experienceArtifactHash(experience) ||
      !bundle ||
      storedBundle?.status !== "immutable" ||
      bundle.artifactId !== experience.id ||
      bundle.mediaType !== "text/html" ||
      bundle.contentHash !== experience.bundleContentHash ||
      bundle.contentHash !== experienceBundleContentHash(bundle.content) ||
      !isSupportedExperienceBundle(bundle.content, experience.id, experience.uiKind)
    ) {
      throw new WorkflowError(
        "EXPERIENCE_ARTIFACT_INTEGRITY_INVALID",
        "Experience artifact or HTML content no longer matches its bound hash",
        409
      );
    }
  }

  private workflowHasCycle(nodes: WorkflowNode[]): boolean {
    const dependencies = new Map(nodes.map((node) => [node.id, node.dependsOn]));
    const visiting = new Set<string>();
    const visited = new Set<string>();
    const visit = (nodeId: string): boolean => {
      if (visiting.has(nodeId)) return true;
      if (visited.has(nodeId)) return false;
      visiting.add(nodeId);
      for (const dependency of dependencies.get(nodeId) ?? []) {
        if (visit(dependency)) return true;
      }
      visiting.delete(nodeId);
      visited.add(nodeId);
      return false;
    };
    return nodes.some((node) => visit(node.id));
  }

  private requireEntity<T>(kind: string, id: string): T {
    const entity = this.db.get<T>(kind, id);
    if (!entity) throw new WorkflowError("NOT_FOUND", `${kind} ${id} was not found`, 404);
    return entity.data;
  }
}

export class WorkflowError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly statusCode: number
  ) {
    super(message);
  }
}

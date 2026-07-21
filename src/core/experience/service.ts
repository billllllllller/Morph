import type {
  ExperienceActionRequest,
  ExperienceArtifact,
  ExperienceBundle,
  InteractionContract,
  ReleaseBundle,
  WorkflowPackage,
  WorkflowProject
} from "../../shared/contracts.js";
import { sha256 } from "../lib/hash.js";
import { TaskService, type TaskDetails } from "../runtime/task-service.js";
import type { MorphDatabase } from "../storage/database.js";
import {
  experienceArtifactHash,
  interactionContractHash,
  releaseBundleHash,
  workflowPackageHash
} from "../workflow/integrity.js";
import {
  experienceBundleContentHash,
  isSupportedExperienceBundle,
  MORPH_RUNTIME_SDK_ABI
} from "./bundle.js";

export interface ExperienceActionExecution {
  id: string;
  artifactId: string;
  releaseBundleId: string;
  actionId: string;
  requestId: string;
  requestHash: string;
  taskId: string;
  createdAt: string;
}

interface ExecutableExperienceGraph {
  release: ReleaseBundle;
  workflow: WorkflowPackage;
  interaction: InteractionContract;
  experience: ExperienceArtifact;
  bundle: ExperienceBundle;
}

export class ExperienceService {
  private readonly tasks: TaskService;

  constructor(
    private readonly db: MorphDatabase,
    taskService?: TaskService
  ) {
    this.tasks = taskService ?? new TaskService(db);
  }

  getBundle(artifactId: string): { artifact: ExperienceArtifact; bundle: ExperienceBundle } {
    const experience = this.requireEntity<ExperienceArtifact>(
      "experience_artifact",
      artifactId,
      "EXPERIENCE_ARTIFACT_NOT_FOUND"
    );
    if (experience.status !== "built" && experience.status !== "published") {
      throw new ExperienceError(409, "EXPERIENCE_ARTIFACT_UNAVAILABLE", "Experience artifact is not serveable");
    }
    const bundle = this.assertExperienceIntegrity(experience);
    return { artifact: experience, bundle };
  }

  executeAction(artifactId: string, request: ExperienceActionRequest): TaskDetails {
    const graph = this.resolveExecutableGraph(artifactId, request.releaseBundleId);
    const action = graph.interaction.actions[request.actionId];
    if (!action) {
      throw new ExperienceError(
        400,
        "EXPERIENCE_ACTION_NOT_ALLOWED",
        `Action ${request.actionId} is not declared by the InteractionContract`
      );
    }
    if (!action.allowedStates.includes("ready")) {
      throw new ExperienceError(
        409,
        "EXPERIENCE_ACTION_STATE_INVALID",
        `Action ${request.actionId} is not permitted from the server-authoritative ready state`
      );
    }
    if (sha256(action.inputSchema) !== sha256(graph.workflow.inputSchema)) {
      throw new ExperienceError(
        409,
        "EXPERIENCE_ACTION_SCHEMA_MISMATCH",
        "Interaction action schema is not bound to the released Workflow input schema"
      );
    }

    const requestHash = sha256({ artifactId, ...request });
    const executionId = sha256({ artifactId, requestId: request.requestId });
    const existing = this.db.get<ExperienceActionExecution>("experience_action_execution", executionId)?.data;
    if (existing) {
      if (existing.requestHash !== requestHash) {
        throw new ExperienceError(
          409,
          "EXPERIENCE_REQUEST_ID_REUSED",
          "requestId has already been used with different action content"
        );
      }
      return this.tasks.getTask(existing.taskId);
    }

    return this.db.transaction(() => {
      // TaskService is the final server-side schema and constraint authority.
      // Invalid input throws before either the Task or this idempotency record is
      // persisted, and start stops at the trusted approval boundary.
      const created = this.tasks.createTask({
        goal: request.payload.goal,
        runtimePreference: "workflow",
        releaseBundleId: graph.release.id,
        input: request.payload.input,
        constraints: request.payload.constraints
      });
      const details = this.tasks.startTask(created.task.id);
      const stoppedAtTrustedApproval = details.task.controllerStatus === "waiting_for_approval"
        && details.approvals.some((approval) => approval.status === "pending");
      const completedReadOnly = details.task.controllerStatus === "stopped"
        && details.task.outcomeStatus === "verified"
        && Boolean(details.task.receiptId)
        && !details.approvals.some((approval) => approval.status === "pending");
      if (!stoppedAtTrustedApproval && !completedReadOnly) {
        throw new ExperienceError(
          409,
          "EXPERIENCE_TRUST_BOUNDARY_INVALID",
          "The released Experience action neither stopped for trusted approval nor completed as a verified read-only workflow"
        );
      }
      const execution: ExperienceActionExecution = {
        id: executionId,
        artifactId,
        releaseBundleId: graph.release.id,
        actionId: request.actionId,
        requestId: request.requestId,
        requestHash,
        taskId: created.task.id,
        createdAt: new Date().toISOString()
      };
      this.db.put("experience_action_execution", execution.id, execution, { status: "accepted" });
      return details;
    });
  }

  private resolveExecutableGraph(artifactId: string, releaseBundleId: string): ExecutableExperienceGraph {
    const release = this.requireEntity<ReleaseBundle>(
      "release_bundle",
      releaseBundleId,
      "RELEASE_BUNDLE_NOT_FOUND"
    );
    if (release.status !== "active") {
      throw new ExperienceError(409, "RELEASE_BUNDLE_DISABLED", "ReleaseBundle is not active");
    }
    if (release.releaseHash !== releaseBundleHash(release)) {
      throw new ExperienceError(409, "RELEASE_BUNDLE_INTEGRITY_INVALID", "ReleaseBundle no longer matches its hash");
    }
    if (release.experienceArtifactId !== artifactId) {
      throw new ExperienceError(
        409,
        "RELEASE_BUNDLE_ARTIFACT_MISMATCH",
        "ReleaseBundle is not bound to the requested Experience artifact"
      );
    }

    const project = this.requireEntity<WorkflowProject>(
      "workflow_project",
      release.projectId,
      "WORKFLOW_PROJECT_NOT_FOUND"
    );
    if (
      project.status !== "published" ||
      project.releaseBundleId !== release.id ||
      project.workflowPackageId !== release.workflowPackageId ||
      project.experienceArtifactId !== release.experienceArtifactId
    ) {
      throw new ExperienceError(
        409,
        "RELEASE_PROJECT_BINDING_INVALID",
        "Published project no longer matches its ReleaseBundle"
      );
    }

    const workflow = this.requireEntity<WorkflowPackage>(
      "workflow_package",
      release.workflowPackageId,
      "WORKFLOW_PACKAGE_NOT_FOUND"
    );
    if (workflow.packageHash !== workflowPackageHash(workflow)) {
      throw new ExperienceError(
        409,
        "WORKFLOW_PACKAGE_INTEGRITY_INVALID",
        "WorkflowPackage no longer matches its hash"
      );
    }
    if (
      workflow.id !== project.workflowPackageId ||
      workflow.projectId !== project.id ||
      workflow.packageHash !== release.workflowPackageHash
    ) {
      throw new ExperienceError(
        409,
        "WORKFLOW_RELEASE_BINDING_INVALID",
        "WorkflowPackage no longer matches the published release"
      );
    }

    const interaction = this.requireEntity<InteractionContract>(
      "interaction_contract",
      release.interactionContractId,
      "INTERACTION_CONTRACT_NOT_FOUND"
    );
    if (interaction.contractHash !== interactionContractHash(interaction)) {
      throw new ExperienceError(
        409,
        "INTERACTION_CONTRACT_INTEGRITY_INVALID",
        "InteractionContract no longer matches its hash"
      );
    }
    if (
      interaction.contractHash !== release.interactionContractHash ||
      interaction.workflowPackageHash !== workflow.packageHash
    ) {
      throw new ExperienceError(
        409,
        "INTERACTION_RELEASE_BINDING_INVALID",
        "InteractionContract no longer matches the released Workflow"
      );
    }

    const experience = this.requireEntity<ExperienceArtifact>(
      "experience_artifact",
      artifactId,
      "EXPERIENCE_ARTIFACT_NOT_FOUND"
    );
    if (experience.status !== "published") {
      throw new ExperienceError(
        409,
        "EXPERIENCE_ARTIFACT_NOT_PUBLISHED",
        "Experience artifact is not published"
      );
    }
    const bundle = this.assertExperienceIntegrity(experience);
    if (
      experience.bundleHash !== release.experienceArtifactHash ||
      experience.workflowPackageHash !== workflow.packageHash ||
      experience.interactionContractHash !== interaction.contractHash ||
      experience.runtimeSdkAbi !== release.runtimeSdkAbi ||
      experience.runtimeSdkAbi !== MORPH_RUNTIME_SDK_ABI
    ) {
      throw new ExperienceError(
        409,
        "EXPERIENCE_RELEASE_BINDING_INVALID",
        "Experience artifact, ABI and released contracts do not match"
      );
    }
    return { release, workflow, interaction, experience, bundle };
  }

  private assertExperienceIntegrity(experience: ExperienceArtifact): ExperienceBundle {
    if (experience.bundleHash !== experienceArtifactHash(experience)) {
      throw new ExperienceError(
        409,
        "EXPERIENCE_ARTIFACT_INTEGRITY_INVALID",
        "Experience artifact no longer matches its hash"
      );
    }
    const storedBundle = this.db.get<ExperienceBundle>("experience_bundle", experience.bundleRef);
    if (!storedBundle) {
      throw new ExperienceError(
        404,
        "EXPERIENCE_BUNDLE_NOT_FOUND",
        `experience_bundle ${experience.bundleRef} was not found`
      );
    }
    const bundle = storedBundle.data;
    if (
      storedBundle.status !== "immutable" ||
      bundle.artifactId !== experience.id ||
      bundle.mediaType !== "text/html" ||
      bundle.contentHash !== experience.bundleContentHash ||
      bundle.contentHash !== experienceBundleContentHash(bundle.content) ||
      !isSupportedExperienceBundle(bundle.content, experience.id, experience.uiKind)
    ) {
      throw new ExperienceError(
        409,
        "EXPERIENCE_BUNDLE_INTEGRITY_INVALID",
        "Experience HTML no longer matches its content address or deterministic bundle"
      );
    }
    return bundle;
  }

  private requireEntity<T>(kind: string, id: string, code: string): T {
    const entity = this.db.get<T>(kind, id);
    if (!entity) throw new ExperienceError(404, code, `${kind} ${id} was not found`);
    return entity.data;
  }
}

export class ExperienceError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly details?: unknown
  ) {
    super(message);
    this.name = "ExperienceError";
  }
}

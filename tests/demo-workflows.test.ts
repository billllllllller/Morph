import { describe, expect, it } from "vitest";
import { bootstrapMorphDemo } from "../src/core/demo/bootstrap.js";
import { EXPERIENCE_CSP } from "../src/core/experience/bundle.js";
import { ExperienceService } from "../src/core/experience/service.js";
import {
  DemoGithubCapabilityAdapter,
  RuntimeError,
  StaticProviderAdapterRegistry,
  TaskService,
  type Invocation,
  type ProviderInvocationContext,
  type RuntimeEvidence,
  type VerificationRun
} from "../src/core/runtime/index.js";
import { MorphDatabase } from "../src/core/storage/database.js";
import type {
  CapabilityDefinition,
  CapabilityRelease,
  ExperienceArtifact,
  Receipt,
  ReleaseBundle,
  WorkflowPackage,
  WorkflowProject
} from "../src/shared/contracts.js";

describe("Morph trip and GitHub demo workflows", () => {
  it("idempotently bootstraps eight active capabilities and two published projects", () => {
    const db = new MorphDatabase(":memory:");
    try {
      bootstrapMorphDemo(db);
      const firstProjectIds = publishedProjects(db).map((project) => project.id).sort();

      bootstrapMorphDemo(db);

      const releases = db
        .list<CapabilityRelease>("capability_release", { status: "active" })
        .map((entity) => entity.data);
      const semanticIds = releases.map((release) => {
        const definition = db.get<CapabilityDefinition>("capability_definition", release.definitionId)?.data;
        if (!definition) throw new Error(`Capability definition ${release.definitionId} is missing`);
        return definition.semanticId;
      });
      const projects = publishedProjects(db);

      expect(releases).toHaveLength(8);
      expect(new Set(semanticIds).size).toBe(8);
      expect(semanticIds).toEqual(expect.arrayContaining([
        "calendar.list_events",
        "calendar.create_event",
        "calendar.get_event",
        "weather.get_forecast",
        "places.search",
        "routes.estimate",
        "github.search_repositories",
        "github.get_repository"
      ]));
      expect(projects).toHaveLength(2);
      expect(projects.map((project) => project.name)).toEqual(expect.arrayContaining([
        "Seattle Trip Planner",
        "GitHub Trend Analyst"
      ]));
      expect(projects.map((project) => project.id).sort()).toEqual(firstProjectIds);
      expect(db.list<ReleaseBundle>("release_bundle", { status: "active" })).toHaveLength(2);

      const tripWorkflow = publishedWorkflow(db, "Seattle Trip Planner").workflow;
      const tripInputProperties = tripWorkflow.inputSchema.properties as Record<
        string,
        Record<string, unknown>
      >;
      expect(tripInputProperties.placeLimit).toMatchObject({
        type: "integer",
        minimum: 1,
        maximum: 10
      });
      expect(tripInputProperties.mobilityMode).toEqual({
        type: "string",
        enum: ["walking", "transit", "driving"]
      });
    } finally {
      db.close();
    }
  });

  it("runs three trip reads before stopping at the trusted calendar approval", () => {
    const db = new MorphDatabase(":memory:");
    try {
      bootstrapMorphDemo(db);
      const { project, workflow, release } = publishedWorkflow(db, "Seattle Trip Planner");
      const capabilityRefs = workflow.nodes
        .filter((node) => node.kind === "capability")
        .map((node) => node.capabilityRef?.split("@")[0]);

      expect(project.status).toBe("published");
      expect(capabilityRefs).toEqual(expect.arrayContaining([
        "weather.get_forecast",
        "places.search",
        "routes.estimate"
      ]));

      const tasks = new TaskService(db, { now: () => new Date("2026-07-21T12:00:00.000Z") });
      const created = tasks.createTask({
        runtimePreference: "workflow",
        releaseBundleId: release.id,
        input: {
          destination: "Seattle",
          startDate: "2026-08-15",
          endDate: "2026-08-16",
          budget: 600,
          interests: ["food", "views"],
          placeLimit: 4,
          arrivalOrigin: "Seattle–Tacoma International Airport",
          mobilityMode: "transit",
          calendarName: "Personal",
          timezone: "America/Los_Angeles"
        }
      });
      const started = tasks.startTask(created.task.id);
      const reads = db
        .list<Invocation>("invocation")
        .map((entity) => entity.data)
        .filter((invocation) => invocation.taskId === created.task.id && invocation.kind === "read");

      expect(started.task).toMatchObject({
        controllerStatus: "waiting_for_approval",
        outcomeStatus: "pending"
      });
      expect(started.approvals).toEqual([
        expect.objectContaining({
          status: "pending",
          preview: expect.objectContaining({ provider: "demo-calendar", operation: "create_event" })
        })
      ]);
      expect(reads).toHaveLength(3);
      expect(reads.every((invocation) => invocation.status === "succeeded")).toBe(true);
      expect(reads.map((invocation) => invocation.capabilityRef.split("@")[0])).toEqual(expect.arrayContaining([
        "weather.get_forecast",
        "places.search",
        "routes.estimate"
      ]));
    } finally {
      db.close();
    }
  });

  it("completes the GitHub Experience action as a verified read-only analysis", () => {
    const db = new MorphDatabase(":memory:");
    try {
      bootstrapMorphDemo(db);
      const { project, release } = publishedWorkflow(db, "GitHub Trend Analyst");
      if (!project.experienceArtifactId) throw new Error("GitHub Experience artifact is missing");
      const experience = db.get<ExperienceArtifact>("experience_artifact", project.experienceArtifactId)?.data;
      if (!experience) throw new Error("GitHub Experience artifact cannot be loaded");

      const service = new ExperienceService(db);
      const result = service.executeAction(experience.id, {
        releaseBundleId: release.id,
        actionId: "github.discover",
        requestId: "github-discovery-demo-1",
        payload: {
          goal: "Find popular AI agent repositories and explain the strongest candidates",
          input: {
            topic: "AI agents",
            language: "Python",
            lookbackDays: 30,
            limit: 5
          },
          constraints: {}
        }
      });

      expect(result.approvals).toHaveLength(0);
      expect(result.task).toMatchObject({
        controllerStatus: "stopped",
        outcomeStatus: "verified",
        stopReason: "read_only_workflow_completed"
      });
      expect(result.task.receiptId).toBeTruthy();

      const receipt = db.get<Receipt>("receipt", result.task.receiptId!)?.data;
      expect(receipt).toMatchObject({
        outcomeStatus: "verified",
        summary: "GitHub repository discovery completed from bounded public reads"
      });
      expect(receipt?.evidence).toEqual([
        expect.objectContaining({ strength: "strong" })
      ]);

      const nodeOutputs = (result.task.context.nodeOutputs ?? {}) as Record<string, unknown>;
      const analysis = (nodeOutputs["analyze-repositories"] ?? {}) as {
        repositories?: Array<{ rank: number; score: number }>;
      };
      expect(analysis.repositories).toBeInstanceOf(Array);
      expect(analysis.repositories?.length).toBeGreaterThan(0);
      expect(analysis.repositories?.map((repository) => repository.rank)).toEqual(
        analysis.repositories?.map((_, index) => index + 1)
      );
      const scores = analysis.repositories?.map((repository) => repository.score) ?? [];
      expect(scores).toEqual([...scores].sort((left, right) => right - left));

      const runs = db
        .list<VerificationRun>("verification_run")
        .map((entity) => entity.data)
        .filter((run) => run.taskId === result.task.id);
      expect(runs).toHaveLength(1);
      expect(runs[0]).toMatchObject({
        scope: "task",
        status: "verified",
        assertionResults: expect.arrayContaining([
          expect.objectContaining({ assertion: "workflow_output_schema", passed: true }),
          expect.objectContaining({ assertion: "repository_search_completed", passed: true }),
          expect.objectContaining({ assertion: "analysis_is_bound_to_read_results", passed: true })
        ])
      });
      const taskInvocationIds = db
        .list<Invocation>("invocation")
        .map((entity) => entity.data)
        .filter((invocation) => invocation.taskId === result.task.id)
        .map((invocation) => invocation.id);
      expect(taskInvocationIds).toContain(runs[0]!.parentInvocationId);
      expect(taskInvocationIds).toContain(runs[0]!.readbackInvocationId);
      const evidence = db
        .list<RuntimeEvidence>("evidence")
        .map((entity) => entity.data)
        .filter((item) => item.taskId === result.task.id);
      expect(evidence).toEqual([
        expect.objectContaining({ verificationRunId: runs[0]!.id, strength: "strong" })
      ]);
      expect(runs[0]!.evidenceIds).toEqual([evidence[0]!.id]);

      const { bundle } = service.getBundle(experience.id);
      expect(bundle.content).toContain('actionId: "github.discover"');
      expect(bundle.content).toContain('button.addEventListener("click", submitAction)');
      expect(bundle.content).toContain("crypto.getRandomValues");
      expect(EXPERIENCE_CSP).toContain("default-src 'none'");
      expect(EXPERIENCE_CSP).toContain("connect-src 'none'");
      expect(bundle.content).toContain("connect-src 'none'");
      for (const networkPrimitive of ["fetch(", "XMLHttpRequest", "WebSocket", "http://", "https://"]) {
        expect(bundle.content).not.toContain(networkPrimitive);
      }
    } finally {
      db.close();
    }
  });

  it("re-ranks GitHub repositories after computing the deterministic score", () => {
    const db = new MorphDatabase(":memory:");
    try {
      bootstrapMorphDemo(db);
      const adapter = new FixtureGithubAdapter("reverse");
      const { tasks, task } = githubRuntime(db, adapter);

      const completed = tasks.startTask(task.id);
      const outputs = completed.task.context.nodeOutputs as Record<string, unknown>;
      const result = outputs.result as { repositories: Array<{ rank: number; score: number }> };
      const scores = result.repositories.map((repository) => repository.score);

      expect(scores).toEqual([...scores].sort((left, right) => right - left));
      expect(result.repositories.map((repository) => repository.rank)).toEqual(
        result.repositories.map((_, index) => index + 1)
      );
    } finally {
      db.close();
    }
  });

  it("completes an empty GitHub search without inventing or reading a fallback repository", () => {
    const db = new MorphDatabase(":memory:");
    try {
      bootstrapMorphDemo(db);
      const adapter = new FixtureGithubAdapter("empty");
      const { tasks, task } = githubRuntime(db, adapter);

      const completed = tasks.startTask(task.id);
      const outputs = completed.task.context.nodeOutputs as Record<string, unknown>;
      const result = outputs.result as { repositories: unknown[] };

      expect(completed.task).toMatchObject({
        controllerStatus: "stopped",
        outcomeStatus: "verified",
        stopReason: "read_only_workflow_completed"
      });
      expect(result.repositories).toEqual([]);
      expect(adapter.getRepositoryCalls).toBe(0);
      expect(
        db.list<Invocation>("invocation")
          .map((entity) => entity.data)
          .filter((invocation) => invocation.taskId === task.id)
          .map((invocation) => invocation.capabilityRef.split("@")[0])
      ).toEqual(["github.search_repositories"]);
    } finally {
      db.close();
    }
  });

  it("fails closed when a read capability returns output outside its locked schema", () => {
    const db = new MorphDatabase(":memory:");
    try {
      bootstrapMorphDemo(db);
      const adapter = new FixtureGithubAdapter("malformed");
      const { tasks, task } = githubRuntime(db, adapter);

      expect(() => tasks.startTask(task.id)).toThrowError(
        expect.objectContaining<Partial<RuntimeError>>({
          code: "CapabilityOutputInvalid",
          statusCode: 502
        })
      );
      expect(tasks.getTask(task.id).task).toMatchObject({
        controllerStatus: "stopped",
        outcomeStatus: "failed",
        stopReason: "CapabilityOutputInvalid"
      });
      expect(tasks.listReceipts(task.id)).toEqual([
        expect.objectContaining({ outcomeStatus: "failed" })
      ]);
      expect(
        db.list<VerificationRun>("verification_run")
          .map((entity) => entity.data)
          .filter((run) => run.taskId === task.id && run.status === "verified")
      ).toHaveLength(0);
      expect(
        db.list<RuntimeEvidence>("evidence")
          .map((entity) => entity.data)
          .filter((item) => item.taskId === task.id && item.strength === "strong")
      ).toHaveLength(0);
      expect(
        db.list<Invocation>("invocation")
          .map((entity) => entity.data)
          .filter((invocation) => invocation.taskId === task.id)
      ).toEqual([
        expect.objectContaining({
          status: "failed",
          error: expect.objectContaining({ code: "CapabilityOutputInvalid" })
        })
      ]);
    } finally {
      db.close();
    }
  });
});

type GithubFixtureMode = "empty" | "malformed" | "reverse";

class FixtureGithubAdapter extends DemoGithubCapabilityAdapter {
  getRepositoryCalls = 0;

  constructor(private readonly mode: GithubFixtureMode) {
    super();
  }

  override invoke(context: ProviderInvocationContext): unknown {
    const semanticId = context.capability.definition.semanticId;
    if (semanticId === "github.search_repositories") {
      if (this.mode === "empty") {
        return { total_count: 0, incomplete_results: false, items: [] };
      }
      if (this.mode === "malformed") {
        return { total_count: 0, incomplete_results: false, items: "invalid" };
      }
      const output = super.invoke(context) as {
        total_count: number;
        incomplete_results: boolean;
        items: unknown[];
      };
      return { ...output, items: [...output.items].reverse() };
    }
    if (semanticId === "github.get_repository") this.getRepositoryCalls += 1;
    return super.invoke(context);
  }
}

function githubRuntime(db: MorphDatabase, adapter: FixtureGithubAdapter) {
  const { release } = publishedWorkflow(db, "GitHub Trend Analyst");
  const tasks = new TaskService(db, {
    now: () => new Date("2026-07-21T12:00:00.000Z"),
    providerAdapterRegistry: new StaticProviderAdapterRegistry([adapter])
  });
  const { task } = tasks.createTask({
    runtimePreference: "workflow",
    releaseBundleId: release.id,
    input: { topic: "AI", lookbackDays: 30, limit: 5 }
  });
  return { tasks, task };
}

function publishedProjects(db: MorphDatabase): WorkflowProject[] {
  return db
    .list<WorkflowProject>("workflow_project", { status: "published" })
    .map((entity) => entity.data);
}

function publishedWorkflow(
  db: MorphDatabase,
  projectName: string
): { project: WorkflowProject; workflow: WorkflowPackage; release: ReleaseBundle } {
  const project = publishedProjects(db).find((candidate) => candidate.name === projectName);
  if (!project?.workflowPackageId || !project.releaseBundleId) {
    throw new Error(`Published demo project ${projectName} is unavailable`);
  }
  const workflow = db.get<WorkflowPackage>("workflow_package", project.workflowPackageId)?.data;
  const release = db.get<ReleaseBundle>("release_bundle", project.releaseBundleId)?.data;
  if (!workflow || !release) throw new Error(`Published artifacts for ${projectName} are unavailable`);
  return { project, workflow, release };
}

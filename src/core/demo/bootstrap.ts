import {
  seedDemoCalendarCapabilities,
  seedDemoGitHubDiscoveryCapabilities,
  seedDemoTripEssentialsCapabilities
} from "../capability/demo.js";
import type { MorphDatabase } from "../storage/database.js";
import { WorkflowService } from "../workflow/service.js";
import { renderTripExperienceBundle } from "../experience/bundle.js";
import { renderGithubDiscoveryExperienceBundle } from "../experience/github-bundle.js";
import type { ExperienceArtifact, ExperienceBundle } from "../../shared/contracts.js";

const TRIP_DEMO_PROJECT_NAME = "Seattle Trip Planner";
const GITHUB_DEMO_PROJECT_NAME = "GitHub Trend Analyst";

/**
 * Idempotent golden-path bootstrap for a demo or automated E2E run. The normal
 * factory screens remain fully usable; this simply prepares the same signed
 * artifacts without requiring a presenter to repeat every click.
 */
export function bootstrapMorphDemo(db: MorphDatabase) {
  const calendar = seedDemoCalendarCapabilities(db);
  const trip = seedDemoTripEssentialsCapabilities(db);
  const github = seedDemoGitHubDiscoveryCapabilities(db);
  const workflows = new WorkflowService(db);
  const ensurePublishedProject = (
    name: string,
    brief: string,
    capabilitySemanticId: string
  ) => {
    let project = workflows.listProjects().find((item) => item.name === name);
    if (!project) {
      project = workflows.createProject({ name, brief });
    }
    const publishedExperience = project.experienceArtifactId
      ? db.get<ExperienceArtifact>("experience_artifact", project.experienceArtifactId)?.data
      : undefined;
    const publishedBundle = publishedExperience
      ? db.get<ExperienceBundle>("experience_bundle", publishedExperience.bundleRef)?.data
      : undefined;
    const currentExperienceHtml = publishedExperience?.uiKind === "generic-workflow"
      ? renderGithubDiscoveryExperienceBundle(publishedExperience.id)
      : publishedExperience
        ? renderTripExperienceBundle(publishedExperience.id)
        : undefined;
    const needsExperienceRefresh = project.status === "published"
      && Boolean(publishedBundle && currentExperienceHtml && publishedBundle.content !== currentExperienceHtml);
    if (needsExperienceRefresh) {
      if (project.releaseBundleId) workflows.disableReleaseBundle(project.releaseBundleId);
      workflows.generate(project.id, capabilitySemanticId);
      project = workflows.getProject(project.id);
    }
    if (project.status === "draft") {
      workflows.generate(project.id, capabilitySemanticId);
      project = workflows.getProject(project.id);
    }
    if (project.status === "generated") {
      const run = workflows.test(project.id);
      if (run.status !== "passed") throw new Error(`The Morph demo workflow ${name} did not pass its release gate`);
      project = workflows.getProject(project.id);
    }
    if (project.status === "tested") workflows.publish(project.id);
    project = workflows.getProject(project.id);
    if (project.releaseBundleId) {
      for (const release of workflows.listReleaseBundles()) {
        if (
          release.projectId === project.id
          && release.id !== project.releaseBundleId
          && release.status === "active"
        ) {
          workflows.disableReleaseBundle(release.id);
        }
      }
    }
    return workflows.getProjectArtifacts(project.id);
  };
  const githubWorkflow = ensurePublishedProject(
    GITHUB_DEMO_PROJECT_NAME,
    "Turn a technology topic into an explicit GitHub search, read public repository metadata, and produce a deterministic evidence-bound ranking without any write approval.",
    "github.search_repositories"
  );
  // Publish the write-capable trip demo last so legacy callers that select the
  // newest active bundle still land on the trusted-approval golden path.
  const tripWorkflow = ensurePublishedProject(
    TRIP_DEMO_PROJECT_NAME,
    "Combine weather, places, and route reads into a two-day Seattle plan, preview the exact calendar effect, ask for trusted approval, and verify the event by readback.",
    "calendar.create_event"
  );

  return {
    capabilities: {
      source: calendar.source,
      sources: [calendar.source, trip.source, github.source],
      registry: github.registry
    },
    workflow: tripWorkflow,
    workflows: {
      trip: tripWorkflow,
      github: githubWorkflow
    }
  };
}

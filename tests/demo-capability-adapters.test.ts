import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  seedDemoGitHubDiscoveryCapabilities,
  seedDemoTripEssentialsCapabilities
} from "../src/core/capability/demo.js";
import {
  DemoGithubCapabilityAdapter,
  DemoTripCapabilityAdapter
} from "../src/core/runtime/demo-capability-adapters.js";
import type {
  CapabilityExecutionBinding,
  ProviderAdapter,
  ProviderInvocationContext
} from "../src/core/runtime/provider-adapter.js";
import { MorphDatabase } from "../src/core/storage/database.js";
import type { RegistryEntry } from "../src/shared/contracts.js";

describe("Morph demo capability adapters", () => {
  let db: MorphDatabase;
  let registry: RegistryEntry[];

  beforeEach(() => {
    db = new MorphDatabase(":memory:");
    seedDemoTripEssentialsCapabilities(db);
    registry = seedDemoGitHubDiscoveryCapabilities(db).registry;
  });

  afterEach(() => {
    db.close();
  });

  it("publishes a satisfiable flattened GitHub repository output contract", () => {
    const outputSchema = binding("github.get_repository").definition.outputSchema;
    const output = invoke(new DemoGithubCapabilityAdapter(), binding("github.get_repository"), {
      owner: "openai",
      repo: "openai-cookbook"
    });

    expect(outputSchema).toMatchObject({ type: "object", additionalProperties: false });
    expect(outputSchema).not.toHaveProperty("allOf");
    expect(outputSchema.required).toEqual(expect.arrayContaining([
      "id",
      "full_name",
      "pushed_at",
      "default_branch",
      "archived",
      "disabled"
    ]));
    expect(outputSchema.properties).toEqual(expect.objectContaining({
      owner: expect.any(Object),
      license: expect.any(Object),
      pushed_at: expect.objectContaining({ format: "date-time" })
    }));
    expect(output).toEqual(expect.objectContaining({
      full_name: "openai/openai-cookbook",
      pushed_at: expect.any(String),
      default_branch: "main",
      archived: false,
      disabled: false
    }));
    expect(output).not.toHaveProperty("help_wanted_issues_count");
  });

  it("materializes the defaults declared by the demo OpenAPI contracts", () => {
    const trip = new DemoTripCapabilityAdapter();
    const github = new DemoGithubCapabilityAdapter();

    const places = invoke(trip, binding("places.search"), {
      destination: "Seattle",
      interests: []
    });
    const route = invoke(trip, binding("routes.estimate"), {
      origin: "SEA",
      destination: "Downtown Seattle"
    });
    const repositories = invoke(github, binding("github.search_repositories"), {
      q: "in:name"
    });

    expect(places.items).toHaveLength(4);
    expect(route.mode).toBe("walking");
    expect(repositories.items).toHaveLength(6);
  });

  it.each([
    ["stars", "ollama/ollama"],
    ["forks", "langchain-ai/langchain"],
    ["help-wanted-issues", "langchain-ai/langchain"],
    ["updated", "ollama/ollama"]
  ])("implements GitHub %s ordering", (sort, expectedFirst) => {
    const result = invoke(new DemoGithubCapabilityAdapter(), binding("github.search_repositories"), {
      q: "in:name",
      sort,
      order: "desc",
      per_page: 10
    });

    expect((result.items as Array<{ full_name: string }>)[0]?.full_name).toBe(expectedFirst);
  });

  it("enforces pushed cutoffs and returns an empty set when no fixture matches", () => {
    const adapter = new DemoGithubCapabilityAdapter();
    const recent = invoke(adapter, binding("github.search_repositories"), {
      q: "ai pushed:>=2026-07-21",
      sort: "updated",
      order: "desc",
      per_page: 10
    });
    const empty = invoke(adapter, binding("github.search_repositories"), {
      q: "ai pushed:>=2027-01-01",
      sort: "stars",
      order: "desc",
      per_page: 10
    });

    expect((recent.items as Array<{ full_name: string }>).map((item) => item.full_name)).toEqual(["ollama/ollama"]);
    expect(empty).toMatchObject({ total_count: 0, incomplete_results: false, items: [] });
  });

  it("matches the exact generated implementation kind and entry", () => {
    const trip = new DemoTripCapabilityAdapter();
    const github = new DemoGithubCapabilityAdapter();
    const weather = binding("weather.get_forecast");
    const search = binding("github.search_repositories");

    expect(trip.supports(weather)).toBe(true);
    expect(github.supports(search)).toBe(true);
    expect(trip.supports(withImplementation(weather, { entry: "GET /other" }))).toBe(false);
    expect(github.supports(withImplementation(search, { kind: "browser" }))).toBe(false);
  });

  function binding(semanticId: string): CapabilityExecutionBinding {
    const entry = registry.find((candidate) => candidate.definition.semanticId === semanticId);
    if (!entry) throw new Error(`Demo registry entry ${semanticId} is missing`);
    return { definition: entry.definition, package: entry.package, release: entry.release };
  }
});

function invoke(
  adapter: ProviderAdapter,
  capability: CapabilityExecutionBinding,
  input: Record<string, unknown>
): Record<string, any> {
  return adapter.invoke({
    capability,
    input,
    connection: {
      connectionRef: "connection:none",
      targetAccountRef: "demo:public",
      scopes: [],
      opaque: Object.freeze({ kind: "demo-test" })
    },
    permit: {} as ProviderInvocationContext["permit"]
  }) as Record<string, any>;
}

function withImplementation(
  capability: CapabilityExecutionBinding,
  patch: Partial<CapabilityExecutionBinding["package"]["implementation"]>
): CapabilityExecutionBinding {
  return {
    ...capability,
    package: {
      ...capability.package,
      implementation: { ...capability.package.implementation, ...patch }
    }
  };
}

import { RuntimeError } from "./errors.js";
import {
  assertConnectionBinding,
  type CapabilityExecutionBinding,
  type ProviderAdapter,
  type ProviderInvocationContext,
  type ProviderPreviewContext,
  type ProviderReadbackInputContext,
  type ProviderReceiptContext,
  type ProviderVerificationContext,
  type ProviderVerificationPlanContext,
  type ProviderVerificationResult
} from "./provider-adapter.js";

interface DemoRepository {
  id: number;
  name: string;
  full_name: string;
  owner: { login: string; html_url: string };
  html_url: string;
  description: string;
  stargazers_count: number;
  forks_count: number;
  open_issues_count: number;
  language: string;
  topics: string[];
  updated_at: string;
  pushed_at: string;
  license: { key: string; name: string };
  help_wanted_issues_count: number;
}

const DEMO_REPOSITORIES: DemoRepository[] = [
  {
    id: 1,
    name: "openai-cookbook",
    full_name: "openai/openai-cookbook",
    owner: { login: "openai", html_url: "https://github.com/openai" },
    html_url: "https://github.com/openai/openai-cookbook",
    description: "Examples and guides for building with OpenAI APIs.",
    stargazers_count: 71000,
    forks_count: 12000,
    open_issues_count: 180,
    language: "Jupyter Notebook",
    topics: ["ai", "examples", "agents", "openai"],
    updated_at: "2026-07-18T12:00:00.000Z",
    pushed_at: "2026-07-18T10:00:00.000Z",
    license: { key: "mit", name: "MIT License" },
    help_wanted_issues_count: 42
  },
  {
    id: 2,
    name: "langchain",
    full_name: "langchain-ai/langchain",
    owner: { login: "langchain-ai", html_url: "https://github.com/langchain-ai" },
    html_url: "https://github.com/langchain-ai/langchain",
    description: "A framework for building applications powered by language models.",
    stargazers_count: 99000,
    forks_count: 16000,
    open_issues_count: 620,
    language: "Python",
    topics: ["agents", "ai", "llm", "orchestration"],
    updated_at: "2026-07-20T09:30:00.000Z",
    pushed_at: "2026-07-20T08:45:00.000Z",
    license: { key: "mit", name: "MIT License" },
    help_wanted_issues_count: 95
  },
  {
    id: 3,
    name: "ollama",
    full_name: "ollama/ollama",
    owner: { login: "ollama", html_url: "https://github.com/ollama" },
    html_url: "https://github.com/ollama/ollama",
    description: "Run and manage large language models locally.",
    stargazers_count: 142000,
    forks_count: 12000,
    open_issues_count: 1150,
    language: "Go",
    topics: ["ai", "llm", "local", "inference"],
    updated_at: "2026-07-21T04:20:00.000Z",
    pushed_at: "2026-07-21T03:50:00.000Z",
    license: { key: "mit", name: "MIT License" },
    help_wanted_issues_count: 70
  },
  {
    id: 4,
    name: "ai",
    full_name: "vercel/ai",
    owner: { login: "vercel", html_url: "https://github.com/vercel" },
    html_url: "https://github.com/vercel/ai",
    description: "A TypeScript toolkit for building AI-powered applications and agents.",
    stargazers_count: 19000,
    forks_count: 3200,
    open_issues_count: 240,
    language: "TypeScript",
    topics: ["agents", "ai", "typescript", "sdk"],
    updated_at: "2026-07-20T18:10:00.000Z",
    pushed_at: "2026-07-20T17:40:00.000Z",
    license: { key: "apache-2.0", name: "Apache License 2.0" },
    help_wanted_issues_count: 31
  },
  {
    id: 5,
    name: "uv",
    full_name: "astral-sh/uv",
    owner: { login: "astral-sh", html_url: "https://github.com/astral-sh" },
    html_url: "https://github.com/astral-sh/uv",
    description: "An extremely fast Python package and project manager written in Rust.",
    stargazers_count: 48000,
    forks_count: 1400,
    open_issues_count: 410,
    language: "Rust",
    topics: ["developer-tools", "python", "rust", "package-manager"],
    updated_at: "2026-07-19T15:45:00.000Z",
    pushed_at: "2026-07-19T14:10:00.000Z",
    license: { key: "apache-2.0", name: "Apache License 2.0" },
    help_wanted_issues_count: 18
  },
  {
    id: 6,
    name: "autogen",
    full_name: "microsoft/autogen",
    owner: { login: "microsoft", html_url: "https://github.com/microsoft" },
    html_url: "https://github.com/microsoft/autogen",
    description: "A framework for creating multi-agent AI applications.",
    stargazers_count: 51000,
    forks_count: 7600,
    open_issues_count: 390,
    language: "Python",
    topics: ["agents", "ai", "multi-agent", "automation"],
    updated_at: "2026-07-20T06:40:00.000Z",
    pushed_at: "2026-07-20T05:55:00.000Z",
    license: { key: "mit", name: "MIT License" },
    help_wanted_issues_count: 63
  }
];

/** Deterministic read adapters used by the prepared demo packs. */
export class DemoTripCapabilityAdapter implements ProviderAdapter {
  readonly id = "morph.demo-trip.v1";

  supports(capability: CapabilityExecutionBinding): boolean {
    const provider = normalizeProvider(capability.package.provider);
    const expectedEntries: Record<string, string> = {
      "weather.get_forecast": "GET /weather/forecast",
      "places.search": "GET /places/search",
      "routes.estimate": "GET /routes/estimate"
    };
    return (provider === "demo_trip" || provider === "trip_demo_morph_local")
      && capability.package.implementation.kind === "official_api"
      && expectedEntries[capability.definition.semanticId] === capability.package.implementation.entry;
  }

  validateInput(context: ProviderPreviewContext): void {
    if (context.capability.definition.semanticId === "weather.get_forecast") {
      requireStrings(context.input, ["destination", "startDate", "endDate"]);
    } else if (context.capability.definition.semanticId === "places.search") {
      requireStrings(context.input, ["destination"]);
    } else if (context.capability.definition.semanticId === "routes.estimate") {
      requireStrings(context.input, ["origin", "destination"]);
    }
  }

  previewEffect(): Record<string, unknown> {
    throw new RuntimeError(409, "EffectPreviewUnsupported", "Demo trip capabilities are read-only");
  }

  invoke(context: ProviderInvocationContext): unknown {
    assertConnectionBinding(context.connection, context.capability);
    const semanticId = context.capability.definition.semanticId;
    if (semanticId === "weather.get_forecast") {
      const destination = String(context.input.destination);
      const startDate = String(context.input.startDate);
      const endDate = String(context.input.endDate);
      const startMs = Date.parse(`${startDate}T00:00:00.000Z`);
      const endMs = Date.parse(`${endDate}T00:00:00.000Z`);
      const dayCount = Number.isFinite(startMs) && Number.isFinite(endMs)
        ? Math.max(1, Math.min(7, Math.floor((endMs - startMs) / 86_400_000) + 1))
        : 1;
      const rainy = destination.toLowerCase().includes("seattle");
      return {
        destination,
        days: Array.from({ length: dayCount }, (_, index) => ({
          date: new Date(startMs + index * 86_400_000).toISOString().slice(0, 10),
          conditions: rainy && index % 2 ? "Light rain" : "Partly cloudy",
          highC: rainy ? 22 - (index % 2) : 25 - (index % 2),
          lowC: rainy ? 14 : 16,
          precipitationChance: rainy && index % 2 ? 0.45 : 0.15
        }))
      };
    }
    if (semanticId === "places.search") {
      const destination = String(context.input.destination);
      const interests = Array.isArray(context.input.interests)
        ? context.input.interests.filter((item): item is string => typeof item === "string")
        : [];
      const requestedLimit = Number(context.input.limit ?? 5);
      const places = [
        { id: "pike-place", name: "Pike Place Market", category: "food", location: "Downtown Seattle", rating: 4.7, estimatedCost: 35 },
        { id: "mopop", name: "Museum of Pop Culture", category: "culture", location: "Seattle Center", rating: 4.6, estimatedCost: 30 },
        { id: "kerry-park", name: "Kerry Park", category: "views", location: "Queen Anne", rating: 4.8, estimatedCost: 0 },
        { id: "ballard-locks", name: "Ballard Locks", category: "neighborhoods", location: "Ballard", rating: 4.7, estimatedCost: 0 }
      ];
      const ranked = [...places].sort((left, right) => {
        const leftMatch = interests.some((interest) => left.category.includes(interest.toLowerCase())) ? 1 : 0;
        const rightMatch = interests.some((interest) => right.category.includes(interest.toLowerCase())) ? 1 : 0;
        return rightMatch - leftMatch;
      });
      return {
        items: ranked.slice(0, Number.isFinite(requestedLimit) ? Math.max(1, Math.min(10, requestedLimit)) : 5)
      };
    }
    if (semanticId === "routes.estimate") {
      const mode = typeof context.input.mode === "string" && context.input.mode.trim() ? context.input.mode : "walking";
      return {
        origin: String(context.input.origin),
        destination: String(context.input.destination),
        mode,
        distanceKm: 23.4,
        durationMinutes: mode === "driving" ? 28 : 42
      };
    }
    throw new RuntimeError(400, "CapabilityUnsupported", `Demo trip does not implement ${semanticId}`);
  }

  verificationAssertion(_context: ProviderVerificationPlanContext): string { return unsupportedVerification(); }
  buildReadbackInput(_context: ProviderReadbackInputContext): Record<string, unknown> { return unsupportedReadback(); }
  verifyReadback(_context: ProviderVerificationContext): ProviderVerificationResult { return unsupportedVerificationResult(); }
  receiptSummary(context: ProviderReceiptContext): string { return context.detail ?? "Demo trip read completed"; }
}

export class DemoGithubCapabilityAdapter implements ProviderAdapter {
  readonly id = "morph.github-discovery-snapshot.v1";

  supports(capability: CapabilityExecutionBinding): boolean {
    const expectedEntries: Record<string, string> = {
      "github.search_repositories": "GET /search/repositories",
      "github.get_repository": "GET /repos/{owner}/{repo}"
    };
    return normalizeProvider(capability.package.provider) === "github"
      && capability.package.implementation.kind === "official_api"
      && expectedEntries[capability.definition.semanticId] === capability.package.implementation.entry;
  }

  validateInput(context: ProviderPreviewContext): void {
    if (context.capability.definition.semanticId === "github.search_repositories") requireStrings(context.input, ["q"]);
    if (context.capability.definition.semanticId === "github.get_repository") requireStrings(context.input, ["owner", "repo"]);
  }

  previewEffect(): Record<string, unknown> {
    throw new RuntimeError(409, "EffectPreviewUnsupported", "GitHub discovery capabilities are read-only");
  }

  invoke(context: ProviderInvocationContext): unknown {
    assertConnectionBinding(context.connection, context.capability);
    const semanticId = context.capability.definition.semanticId;
    if (semanticId === "github.search_repositories") {
      const q = String(context.input.q).toLowerCase();
      const languageMatch = q.match(/language:([^\s]+)/)?.[1]?.replaceAll("-", " ");
      const pushedConstraint = parsePushedConstraint(q);
      const terms = q
        .replace(/(?:language|created|pushed|stars|forks):[^\s]+/g, "")
        .replace(/\bin:(?:name|description|readme)(?:,(?:name|description|readme))*/g, "")
        .split(/\s+/)
        .map((item) => item.replace(/[^a-z0-9_-]/g, ""))
        .filter((item) => item.length > 1 && !["and", "or"].includes(item));
      let items = DEMO_REPOSITORIES.filter((repository) => {
        const haystack = `${repository.full_name} ${repository.description} ${repository.language} ${repository.topics.join(" ")}`.toLowerCase();
        const topicMatches = terms.length === 0 || terms.some((term) => haystack.includes(term));
        const languageMatches = !languageMatch || repository.language.toLowerCase().replaceAll(" ", "-") === languageMatch;
        const pushedMatches = !pushedConstraint || matchesPushedConstraint(repository.pushed_at, pushedConstraint);
        return topicMatches && languageMatches && pushedMatches;
      });
      const sort = String(context.input.sort ?? "stars");
      const ascending = String(context.input.order ?? "desc") === "asc";
      items.sort((left, right) => {
        const delta = repositorySortValue(left, sort) - repositorySortValue(right, sort);
        if (delta !== 0) return ascending ? delta : -delta;
        return left.full_name.localeCompare(right.full_name);
      });
      const requestedLimit = Number(context.input.per_page ?? 10);
      const limit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(10, requestedLimit)) : 10;
      return {
        total_count: items.length,
        incomplete_results: false,
        items: items.slice(0, limit).map(({ license: _license, help_wanted_issues_count: _helpWanted, ...repository }) => repository)
      };
    }
    if (semanticId === "github.get_repository") {
      const fullName = `${String(context.input.owner)}/${String(context.input.repo)}`.toLowerCase();
      const repository = DEMO_REPOSITORIES.find((candidate) => candidate.full_name.toLowerCase() === fullName);
      if (!repository) throw new RuntimeError(404, "DemoRepositoryNotFound", `${fullName} is not in the demo snapshot`);
      const { help_wanted_issues_count: _helpWanted, ...publicRepository } = repository;
      return {
        ...publicRepository,
        default_branch: "main",
        archived: false,
        disabled: false,
        subscribers_count: Math.max(1, Math.round(repository.stargazers_count / 300))
      };
    }
    throw new RuntimeError(400, "CapabilityUnsupported", `GitHub demo does not implement ${semanticId}`);
  }

  verificationAssertion(_context: ProviderVerificationPlanContext): string { return unsupportedVerification(); }
  buildReadbackInput(_context: ProviderReadbackInputContext): Record<string, unknown> { return unsupportedReadback(); }
  verifyReadback(_context: ProviderVerificationContext): ProviderVerificationResult { return unsupportedVerificationResult(); }
  receiptSummary(context: ProviderReceiptContext): string { return context.detail ?? "GitHub discovery read completed"; }
}

function requireStrings(input: Record<string, unknown>, fields: string[]): void {
  const missing = fields.filter((field) => typeof input[field] !== "string" || !input[field].trim());
  if (missing.length) throw new RuntimeError(400, "DemoCapabilityInputInvalid", `Missing ${missing.join(", ")}`);
}

function normalizeProvider(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
}

interface PushedConstraint {
  operator: ">=" | ">" | "<=" | "<" | "=";
  timestamp: number;
  date: string;
}

function parsePushedConstraint(query: string): PushedConstraint | undefined {
  const match = query.match(/\bpushed:(>=|<=|>|<)?(\d{4}-\d{2}-\d{2})\b/);
  if (!match?.[2]) return undefined;
  const timestamp = Date.parse(`${match[2]}T00:00:00.000Z`);
  if (!Number.isFinite(timestamp)) return undefined;
  return {
    operator: (match[1] as PushedConstraint["operator"] | undefined) ?? "=",
    timestamp,
    date: match[2]
  };
}

function matchesPushedConstraint(value: string, constraint: PushedConstraint): boolean {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return false;
  if (constraint.operator === ">=") return timestamp >= constraint.timestamp;
  if (constraint.operator === ">") return timestamp > constraint.timestamp;
  if (constraint.operator === "<=") return timestamp <= constraint.timestamp + 86_400_000 - 1;
  if (constraint.operator === "<") return timestamp < constraint.timestamp;
  return value.slice(0, 10) === constraint.date;
}

function repositorySortValue(repository: DemoRepository, sort: string): number {
  if (sort === "forks") return repository.forks_count;
  if (sort === "help-wanted-issues") return repository.help_wanted_issues_count;
  if (sort === "updated") return Date.parse(repository.updated_at);
  return repository.stargazers_count;
}

function unsupportedVerification(): never {
  throw new RuntimeError(409, "VerificationUnsupported", "Read-only demo capabilities do not define write verification");
}

function unsupportedReadback(): never {
  throw new RuntimeError(409, "VerificationUnsupported", "Read-only demo capabilities do not define write readback");
}

function unsupportedVerificationResult(): never {
  throw new RuntimeError(409, "VerificationUnsupported", "Read-only demo capabilities do not define write verification");
}

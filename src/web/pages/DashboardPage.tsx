import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  ArrowRight,
  ArrowUp,
  Boxes,
  FileCode2,
  PlayCircle,
  Workflow
} from "lucide-react";
import { Link, useNavigate } from "react-router-dom";
import type { RegistryEntry, WorkflowProject } from "@shared/contracts";
import {
  capabilityApi,
  describeApiError,
  workflowApi
} from "@web/lib/api";
import { formatDate } from "@web/lib/format";
import {
  EmptyState,
  ErrorState,
  LoadingState,
  Panel,
  PanelHeader,
  StatusPill
} from "@web/components/ui";

interface DashboardData {
  registry: RegistryEntry[];
  projects: WorkflowProject[];
}

const starterPrompts = [
  "Plan a Seattle weekend around my calendar and a $600 budget",
  "Find popular GitHub repositories about AI agents and explain why they stand out"
];

export function DashboardPage() {
  const navigate = useNavigate();
  const [data, setData] = useState<DashboardData>({ registry: [], projects: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [intent, setIntent] = useState("");

  function composeIntent(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const brief = intent.trim();
    if (!brief) return;
    navigate(`/workflows?brief=${encodeURIComponent(brief)}`);
  }

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [registryResult, projectResult] = await Promise.allSettled([
      capabilityApi.listRegistry(),
      workflowApi.listProjects()
    ]);

    setData({
      registry: registryResult.status === "fulfilled" ? registryResult.value : [],
      projects: projectResult.status === "fulfilled" ? projectResult.value : []
    });

    const failures = [registryResult, projectResult].filter((result) => result.status === "rejected");
    if (failures.length === 2) {
      setError(describeApiError((failures[0] as PromiseRejectedResult).reason));
    } else if (failures.length > 0) {
      setError(`${failures.length} workspace section${failures.length > 1 ? "s" : ""} could not be refreshed.`);
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const recentProjects = [...data.projects]
    .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime())
    .slice(0, 4);

  return (
    <div className="page-stack">
      <section className="command-hero" aria-labelledby="command-hero-title">
        <div className="command-hero__main">
          <div className="command-hero__copy">
            <h1 id="command-hero-title">What do you want to make possible?</h1>
            <p>
              Describe an outcome across your tools. Morph turns it into a visible workflow you can inspect, edit,
              approve when needed, and verify against capability results.
            </p>
            <form className="intent-composer" onSubmit={composeIntent}>
              <textarea
                value={intent}
                onChange={(event) => setIntent(event.target.value)}
                aria-label="Describe the outcome you want Morph to orchestrate"
                placeholder="Plan a trip, or discover GitHub projects worth evaluating…"
                rows={3}
              />
              <div className="intent-composer__footer">
                <span>
                  <Boxes size={15} />
                  {loading ? "Reading workspace context…" : `${data.registry.length} capabilities available`}
                </span>
                <button type="submit" disabled={!intent.trim()} aria-label="Continue in Workflow Studio">
                  <ArrowUp size={17} />
                </button>
              </div>
            </form>
            <div className="intent-suggestions" aria-label="Example outcomes">
              <span>Try</span>
              {starterPrompts.map((prompt) => (
                <button type="button" onClick={() => setIntent(prompt)} key={prompt}>{prompt}</button>
              ))}
            </div>
            <Link to="/capabilities" className="intent-secondary-link">
              Need another platform? Connect its capabilities <ArrowRight size={13} />
            </Link>
          </div>

          <div className="quiet-process" aria-label="How Morph handles an outcome">
            {[
              ["01", "Understand", "Clarify the goal"],
              ["02", "Compose", "Make the workflow visible"],
              ["03", "Approve", "Preview exact effects"],
              ["04", "Verify", "Read back the result"]
            ].map(([index, label, detail]) => (
              <span key={label}>
                <small>{index}</small>
                <strong>{label}</strong>
                <em>{detail}</em>
              </span>
            ))}
          </div>
        </div>

      </section>

      {error ? <ErrorState message={error} onRetry={() => void load()} compact /> : null}

      <section className="dashboard-grid dashboard-grid--lower">
        <Panel>
          <PanelHeader
            title="Recent workflow projects"
            description="Your latest generated and published workflow versions"
            action={<Link className="text-link" to="/workflows">View studio <ArrowRight size={13} /></Link>}
          />
          {loading ? (
            <LoadingState label="Loading projects…" />
          ) : recentProjects.length ? (
            <div className="resource-list">
              {recentProjects.map((project) => (
                <Link to={`/workflows?project=${encodeURIComponent(project.id)}`} className="resource-row" key={project.id}>
                  <span className="resource-row__icon resource-row__icon--purple"><FileCode2 size={17} /></span>
                  <span className="resource-row__main">
                    <strong>{project.name}</strong>
                    <small>{project.brief || "No brief added yet"}</small>
                  </span>
                  <span className="resource-row__meta">
                    <StatusPill status={project.status} />
                    <small>{formatDate(project.updatedAt)}</small>
                  </span>
                </Link>
              ))}
            </div>
          ) : (
            <EmptyState
              icon={<Workflow size={23} />}
              title="No workflows yet"
              description="Create a brief and let the local deterministic builder produce the first reviewed task experience."
              action={<Link className="button button--secondary button--sm" to="/workflows">Open Workflow Studio</Link>}
            />
          )}
        </Panel>

        <Panel>
          <PanelHeader title="Active capability releases" description="Current demo environment registry" />
          {loading ? (
            <LoadingState label="Loading registry…" />
          ) : data.registry.length ? (
            <div className="resource-list">
              {data.registry.slice(0, 4).map((entry) => (
                <Link to="/capabilities?tab=registry" className="resource-row" key={entry.release.id}>
                  <span className="resource-row__icon"><Boxes size={17} /></span>
                  <span className="resource-row__main">
                    <strong>{entry.definition.name || entry.definition.semanticId}</strong>
                    <small>{entry.package.provider}</small>
                  </span>
                  <span className="resource-row__meta">
                    <StatusPill status={entry.health} />
                    <small>v{entry.definition.version}</small>
                  </span>
                </Link>
              ))}
            </div>
          ) : (
            <EmptyState
              icon={<Boxes size={23} />}
              title="Registry is empty"
              description="Import an OpenAPI contract to publish the first private capability."
              action={<Link className="button button--secondary button--sm" to="/capabilities">Open Capability Factory</Link>}
            />
          )}
        </Panel>
      </section>

      <Panel className="next-step-banner">
        <span className="next-step-banner__icon"><PlayCircle size={23} /></span>
        <div>
          <strong>Ready to try a published workflow?</strong>
          <p>Use its interface, review the exact external change, and inspect the verified result.</p>
        </div>
        <Link className="button button--primary button--md" to="/runtime">Start a run <ArrowRight size={15} /></Link>
      </Panel>
    </div>
  );
}

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  ArrowRight,
  Boxes,
  Braces,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleDot,
  Code2,
  FileCode2,
  FlaskConical,
  GitBranch,
  LayoutDashboard,
  LockKeyhole,
  MousePointer2,
  PackageCheck,
  Play,
  Plus,
  RefreshCw,
  Route,
  ShieldCheck,
  Sparkles,
  UserRoundCheck,
  WandSparkles,
  Workflow,
  X
} from "lucide-react";
import type { WorkflowNode, WorkflowProject } from "@shared/contracts";
import {
  describeApiError,
  workflowApi,
  type WorkflowProjectDetail
} from "@web/lib/api";
import { compactId, formatDate, shortHash } from "@web/lib/format";
import {
  Button,
  DefinitionList,
  EmptyState,
  ErrorState,
  Field,
  LoadingState,
  PageHeader,
  Panel,
  PanelHeader,
  SegmentedControl,
  StatusPill,
  SuccessNotice
} from "@web/components/ui";

type StudioView = "graph" | "experience" | "manifest";

const tripBrief = `Build a two-day Seattle trip planner around the user's calendar, budget and interests.

Read the user's existing calendar and compare activity options. Let the user replace a place or adjust the budget. Before creating calendar events, show an exact effect preview in the trusted approval surface. Read the created events back and produce a verified receipt.`;

const githubBrief = `Build a read-only GitHub repository discovery workflow.

Turn the user's topic, language, activity window and result limit into an explicit repository search. Read public repository metadata, rank the results using deterministic adoption and activity signals, explain why each project stands out, and bind the analysis to a verified receipt without asking for write approval.`;

function nodeIcon(kind: WorkflowNode["kind"]) {
  if (kind === "capability") return <Boxes size={16} />;
  if (kind === "transform") return <Braces size={16} />;
  if (kind === "user_input") return <MousePointer2 size={16} />;
  if (kind === "approval") return <UserRoundCheck size={16} />;
  if (kind === "verification") return <ShieldCheck size={16} />;
  return <CheckCircle2 size={16} />;
}

function nodePurpose(node: WorkflowNode): string {
  if (node.kind === "capability") return "Calls a version-locked capability through Morph's runtime contract.";
  if (node.kind === "transform") return "Turns earlier outputs into deterministic input for the next step.";
  if (node.kind === "user_input") return "Collects a user decision without granting execution authority.";
  if (node.kind === "approval") return "Stops before a consequential effect and opens the trusted approval surface.";
  if (node.kind === "verification") return "Reads the provider result back and checks the declared success condition.";
  return "Presents the bounded result and its verification state to the user.";
}

function WorkflowGraph({
  nodes,
  onDraftRevision
}: {
  nodes: WorkflowNode[];
  onDraftRevision: (node: WorkflowNode) => void;
}) {
  const [selectedNodeId, setSelectedNodeId] = useState<string>();

  if (!nodes.length) {
    return (
      <EmptyState
        icon={<Workflow size={24} />}
        title="No compiled graph"
        description="Generate the project to compile a canonical Workflow IR and inspect the typed nodes here."
      />
    );
  }

  const selectedNode = nodes.find((node) => node.id === selectedNodeId) ?? nodes[0];
  const dependencyNames = selectedNode.dependsOn
    .map((dependencyId) => nodes.find((node) => node.id === dependencyId)?.name ?? dependencyId);
  const bindingCount = Object.keys(selectedNode.inputBindings ?? {}).length;
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const depthById = new Map<string, number>();
  const resolveDepth = (node: WorkflowNode, visiting = new Set<string>()): number => {
    const cached = depthById.get(node.id);
    if (cached !== undefined) return cached;
    if (visiting.has(node.id)) return 0;
    const nextVisiting = new Set(visiting).add(node.id);
    const dependencyDepths = node.dependsOn
      .map((dependencyId) => nodeById.get(dependencyId))
      .filter((dependency): dependency is WorkflowNode => Boolean(dependency))
      .map((dependency) => resolveDepth(dependency, nextVisiting));
    const depth = dependencyDepths.length ? Math.max(...dependencyDepths) + 1 : 0;
    depthById.set(node.id, depth);
    return depth;
  };
  const stages = [...nodes.reduce((groups, node) => {
    const depth = resolveDepth(node);
    groups.set(depth, [...(groups.get(depth) ?? []), node]);
    return groups;
  }, new Map<number, WorkflowNode[]>()).entries()].sort(([left], [right]) => left - right);
  const consequentialNode = nodes.find((node) => node.kind === "capability" && /(create|update|delete|book|send|write)/i.test(`${node.id} ${node.capabilityRef ?? ""}`));

  return (
    <div className="workflow-graph" aria-label="Workflow graph">
      <div className="workflow-graph__canvas">
        <div className="workflow-graph__lane-label"><span /> Compiled execution stages <small>Parallel steps share a column</small></div>
        <div className="workflow-graph__track">
          {stages.map(([depth, stageNodes], stageIndex) => (
            <div className="workflow-stage-wrap" key={depth}>
              {consequentialNode && stageNodes.some((node) => node.id === consequentialNode.id) ? (
                <div className="workflow-policy-gate">
                  <span><UserRoundCheck size={16} /></span>
                  <div><strong>Trusted approval before the write</strong><small>Morph opens an exact-effect review before “{consequentialNode.name}”. The generated interface cannot approve it.</small></div>
                </div>
              ) : null}
              <div className="workflow-stage">
                <span className="workflow-stage__label">Stage {stageIndex + 1}</span>
                {stageNodes.map((node) => {
                  const nodeIndex = nodes.findIndex((candidate) => candidate.id === node.id);
                  return (
                    <button
                      type="button"
                      key={node.id}
                      className={`workflow-node workflow-node--${node.kind} ${selectedNode.id === node.id ? "is-selected" : ""}`}
                      aria-pressed={selectedNode.id === node.id}
                      onClick={() => setSelectedNodeId(node.id)}
                    >
                      <span className="workflow-node__step">{String(nodeIndex + 1).padStart(2, "0")}</span>
                      <span className="workflow-node__icon">{nodeIcon(node.kind)}</span>
                      <div className="workflow-node__content">
                        <div className="workflow-node__top">
                          <StatusPill status={node.kind} tone={node.kind === "approval" ? "warning" : node.kind === "verification" ? "success" : "neutral"} />
                        </div>
                        <strong>{node.name}</strong>
                      </div>
                    </button>
                  );
                })}
              </div>
              {stageIndex < stages.length - 1 ? <div className="workflow-edge"><span /><ChevronRight size={16} /></div> : null}
            </div>
          ))}
        </div>
        <div className="graph-legend">
          <span><i className="legend-dot legend-dot--read" /> Capability / computation</span>
          <span><i className="legend-dot legend-dot--human" /> Human interaction</span>
          <span><i className="legend-dot legend-dot--trust" /> Trusted approval / verification</span>
        </div>
      </div>
      <div className="workflow-node-inspector" aria-live="polite">
        <div className="workflow-node-inspector__icon">{nodeIcon(selectedNode.kind)}</div>
        <div className="workflow-node-inspector__copy">
          <span className="section-kicker">Selected step</span>
          <h3>{selectedNode.name}</h3>
          <p>{nodePurpose(selectedNode)}</p>
        </div>
        <div className="workflow-node-inspector__facts">
          <span><GitBranch size={13} /><strong>{dependencyNames.length ? `${dependencyNames.length} upstream` : "Entry point"}</strong><small>{dependencyNames.length ? dependencyNames.join(" · ") : "Starts from workflow input"}</small></span>
          <span><Boxes size={13} /><strong>{selectedNode.capabilityRef ? "Version locked" : "Internal step"}</strong><small>{selectedNode.capabilityRef ?? `${bindingCount} input bindings`}</small></span>
        </div>
        <Button size="sm" variant="secondary" onClick={() => onDraftRevision(selectedNode)}>
          <Sparkles size={14} /> Add revision note
        </Button>
      </div>
    </div>
  );
}

function ExperiencePreview({ project }: { project: WorkflowProjectDetail }) {
  const experience = project.experienceArtifact;
  if (!experience) {
    return (
      <div className="experience-stage">
        <EmptyState
          icon={<LayoutDashboard size={24} />}
          title="No interface generated yet"
          description="Create the workflow first. Morph will then produce a reviewable interface bound to that workflow version."
        />
      </div>
    );
  }

  const isGithub = experience.uiKind === "generic-workflow";
  const fields = isGithub
    ? ["Topic", "Language", "Recent activity", "Result limit"]
    : ["Destination", "Start date · YYYY-MM-DD", "End date · YYYY-MM-DD", "Budget", "Calendar", "Interests", "Timezone"];
  return (
    <div className="experience-stage">
      <div className="experience-browser">
        <div className="experience-browser__bar">
          <span className="browser-dots"><i /><i /><i /></span>
          <span className="browser-address">morph.app/task/preview</span>
          <StatusPill status={experience.status} tone="purple" />
        </div>
        <div className="studio-experience-blueprint">
          <div className="studio-experience-blueprint__heading">
            <span><LayoutDashboard size={20} /></span>
            <div>
              <small>{isGithub ? "Generated discovery interface" : "Generated trip interface"}</small>
              <h3>{experience.name}</h3>
              <p>{isGithub
                ? "This interface runs bounded public reads and presents the deterministic ranking returned by the workflow."
                : "This interface collects the inputs declared by the current workflow. It does not contain fabricated itinerary results."}</p>
            </div>
          </div>
          <div className="studio-experience-fields" aria-label="Generated interface fields">
            {fields.map((field) => <span key={field}>{field}</span>)}
          </div>
          <div className="studio-experience-boundary">
            <LockKeyhole size={15} />
            <span>{isGithub
              ? "The interface can request public reads only. Results remain bound to the Runtime receipt."
              : "The interface can propose this workflow. External changes remain locked until approval in Runs."}</span>
          </div>
        </div>
      </div>
      <details className="studio-experience-details technical-details">
        <summary><span>Artifact details</span><small>Interface binding</small></summary>
        <div className="studio-experience-details__content">
          <DefinitionList items={[
            { label: "Runtime SDK ABI", value: experience.runtimeSdkAbi },
            { label: "Interaction contract", value: <code>{shortHash(project.interactionContract?.contractHash)}</code> },
            { label: "Experience artifact", value: `${experience.name} · ${experience.status}` }
          ]} />
        </div>
      </details>
    </div>
  );
}

export function WorkflowStudioPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const incomingBrief = searchParams.get("brief")?.trim() ?? "";
  const incomingProjectId = searchParams.get("project")?.trim() ?? "";
  const [projects, setProjects] = useState<WorkflowProject[]>([]);
  const [selectedId, setSelectedId] = useState<string>();
  const [detail, setDetail] = useState<WorkflowProjectDetail | null>(null);
  const [view, setView] = useState<StudioView>("graph");
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [instruction, setInstruction] = useState("");
  const [form, setForm] = useState({ name: "", brief: "" });
  const instructionRef = useRef<HTMLTextAreaElement>(null);

  const loadProjects = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await workflowApi.listProjects();
      setProjects(next);
      setSelectedId((current) => {
        if (incomingProjectId && next.some((project) => project.id === incomingProjectId)) return incomingProjectId;
        if (current && next.some((project) => project.id === current)) return current;
        return next[0]?.id;
      });
    } catch (nextError) {
      setError(describeApiError(nextError));
      setProjects([]);
    } finally {
      setLoading(false);
    }
  }, [incomingProjectId]);

  const loadDetail = useCallback(async (projectId: string) => {
    setDetailLoading(true);
    setError(null);
    try {
      const next = await workflowApi.getProject(projectId);
      setDetail(next);
    } catch (nextError) {
      setError(describeApiError(nextError));
      setDetail(null);
    } finally {
      setDetailLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProjects();
  }, [loadProjects]);

  useEffect(() => {
    if (!incomingBrief) return;
    setForm((current) => ({ ...current, brief: current.brief || incomingBrief }));
    setShowCreate(true);
    setSearchParams({}, { replace: true });
  }, [incomingBrief, setSearchParams]);

  useEffect(() => {
    if (selectedId) void loadDetail(selectedId);
    else setDetail(null);
  }, [selectedId, loadDetail]);

  function syncProject(next: WorkflowProjectDetail) {
    setDetail(next);
    setSelectedId(next.id);
    setProjects((current) => {
      const exists = current.some((project) => project.id === next.id);
      return exists ? current.map((project) => project.id === next.id ? next : project) : [next, ...current];
    });
  }

  function selectProject(projectId: string) {
    if (projectId !== selectedId) {
      setInstruction("");
      setNotice(null);
    }
    setSelectedId(projectId);
  }

  function draftNodeRevision(node: WorkflowNode) {
    setInstruction(`Revision note for “${node.name}”: `);
    window.requestAnimationFrame(() => {
      instructionRef.current?.focus();
      instructionRef.current?.setSelectionRange(instructionRef.current.value.length, instructionRef.current.value.length);
    });
  }

  async function createProject(event: FormEvent) {
    event.preventDefault();
    setBusy("create");
    setError(null);
    try {
      const created = await workflowApi.createProject(form);
      syncProject(created);
      setShowCreate(false);
      setForm({ name: "", brief: "" });
      setNotice("Project created. Build the first deterministic Workflow and reviewed built-in Experience revision when ready.");
    } catch (nextError) {
      setError(describeApiError(nextError));
    } finally {
      setBusy(null);
    }
  }

  async function generate() {
    if (!detail) return;
    setBusy("generate");
    setError(null);
    setNotice(null);
    try {
      const next = await workflowApi.generate(detail.id, instruction || undefined);
      syncProject(next);
      setInstruction("");
      setView("graph");
      setNotice("Draft regenerated from the current demo template. Review the steps, then run checks before publishing.");
    } catch (nextError) {
      setError(describeApiError(nextError));
    } finally {
      setBusy(null);
    }
  }

  async function runTests() {
    if (!detail) return;
    setBusy("test");
    setError(null);
    setNotice(null);
    try {
      const testRun = await workflowApi.runTests(detail.id);
      const next = { ...detail, testRun, status: testRun.status === "passed" ? "tested" as const : detail.status };
      syncProject(next);
      setNotice(testRun.status === "passed" ? "All release gates passed." : "The test run completed with issues to review.");
    } catch (nextError) {
      setError(describeApiError(nextError));
    } finally {
      setBusy(null);
    }
  }

  async function publish() {
    if (!detail) return;
    setBusy("publish");
    setError(null);
    setNotice(null);
    try {
      const next = await workflowApi.publish(detail.id);
      syncProject(next);
      setNotice("ReleaseBundle published. It is now available in the Runtime Lab.");
    } catch (nextError) {
      setError(describeApiError(nextError));
    } finally {
      setBusy(null);
    }
  }

  const workflowManifest = useMemo(() => {
    if (!detail) return null;
    return {
      project: { id: detail.id, name: detail.name, status: detail.status },
      workflowPackage: detail.workflowPackage ?? null,
      interactionContract: detail.interactionContract ?? null,
      experienceArtifact: detail.experienceArtifact ?? null,
      releaseBundle: detail.releaseBundle ?? null
    };
  }, [detail]);

  const testChecks = detail?.testRun?.checks ?? [
    { name: "Workflow schema", status: detail?.workflowPackage ? "passed" as const : "running" as const, detail: "Canonical IR and typed bindings" },
    { name: "Interaction contract", status: detail?.interactionContract ? "passed" as const : "running" as const, detail: "Views, actions and trusted slots" },
    { name: "Unknown outcome path", status: "running" as const, detail: "Write retry remains disabled" }
  ];

  const lifecycle = detail ? [
    { label: "Brief", detail: "Outcome defined", done: true, active: false },
    { label: "Compose", detail: "Workflow + interface", done: Boolean(detail.workflowPackage), active: !detail.workflowPackage },
    { label: "Check", detail: "Dry-run release gates", done: detail.testRun?.status === "passed", active: Boolean(detail.workflowPackage && detail.testRun?.status !== "passed") },
    { label: "Publish", detail: "Ready for Runs", done: Boolean(detail.releaseBundle), active: Boolean(detail.testRun?.status === "passed" && !detail.releaseBundle) }
  ] : [];

  return (
    <div className="page-stack studio-page">
      <PageHeader
        eyebrow="Workflow Studio"
        title="Turn an outcome into a workflow."
        description="Describe what the user needs, review the compiled stages, then check and publish the experience."
        actions={
          <div className="button-row">
            <Button variant="secondary" onClick={() => void loadProjects()} disabled={loading}>
              <RefreshCw size={16} /> Refresh
            </Button>
            <Button variant="primary" onClick={() => setShowCreate(true)}><Plus size={16} /> New workflow</Button>
          </div>
        }
      />

      {error ? <ErrorState message={error} compact /> : null}
      {notice ? <SuccessNotice>{notice}</SuccessNotice> : null}

      <section className="studio-layout">
        <Panel padding={false} className="studio-projects">
          <div className="factory-list-panel__header">
            <div><span className="section-kicker">Workspace</span><h2>Workflows</h2></div>
            <button className="icon-button icon-button--bordered" type="button" onClick={() => setShowCreate(true)} aria-label="New project"><Plus size={17} /></button>
          </div>
          {loading ? (
            <LoadingState label="Loading projects…" />
          ) : projects.length ? (
            <div className="selection-list">
              {projects.map((project) => (
                <button
                  type="button"
                  key={project.id}
                  onClick={() => selectProject(project.id)}
                  className={`selection-item selection-item--project ${selectedId === project.id ? "is-selected" : ""}`}
                >
                  <span className="selection-item__icon"><Workflow size={17} /></span>
                  <span className="selection-item__main"><strong>{project.name}</strong><small>Updated {formatDate(project.updatedAt)}</small></span>
                  <StatusPill status={project.status} />
                </button>
              ))}
            </div>
          ) : (
            <EmptyState
              icon={<WandSparkles size={23} />}
              title="No factory projects"
              description="Create a brief to build the first deterministic WorkflowPackage and reviewed built-in ExperienceArtifact."
              action={<Button size="sm" onClick={() => setShowCreate(true)}>Create project</Button>}
            />
          )}
        </Panel>

        <div className="studio-workspace">
          {detailLoading ? (
            <Panel><LoadingState label="Loading project artifacts…" /></Panel>
          ) : !detail ? (
            <Panel>
              <EmptyState
                icon={<Workflow size={25} />}
                title="Choose a project to start"
                description="The workspace combines the brief, compiled graph, reviewed built-in Experience preview, test report and immutable release."
              />
            </Panel>
          ) : (
            <>
              <Panel className="studio-brief-card">
                <div className="studio-project-heading">
                  <div>
                    <span className="eyebrow">Workflow project</span>
                    <h2>{detail.name}</h2>
                    <p>{detail.brief}</p>
                  </div>
                  <div className="studio-project-heading__meta">
                    <StatusPill status={detail.status} />
                    <span>Revision updated {formatDate(detail.updatedAt)}</span>
                  </div>
                </div>
                <div className="studio-lifecycle" aria-label="Workflow production progress">
                  {lifecycle.map((stage, index) => (
                    <div key={stage.label} className={`${stage.done ? "is-done" : ""} ${stage.active ? "is-active" : ""}`}>
                      <span>{stage.done ? <Check size={12} /> : index + 1}</span>
                      <div><strong>{stage.label}</strong><small>{stage.detail}</small></div>
                      {index < lifecycle.length - 1 ? <i /> : null}
                    </div>
                  ))}
                </div>
                <div className="agent-instruction-box">
                  <span className="agent-instruction-box__icon"><Sparkles size={19} /></span>
                  <textarea
                    ref={instructionRef}
                    value={instruction}
                    onChange={(event) => setInstruction(event.target.value)}
                    placeholder={detail.workflowPackage ? "Add revision guidance for the next demo build…" : "Optional guidance for the first demo build…"}
                    rows={2}
                  />
                  <Button
                    variant="primary"
                    onClick={() => void generate()}
                    loading={busy === "generate"}
                    disabled={Boolean(detail.workflowPackage) && !instruction.trim()}
                  >
                    <Sparkles size={16} /> {detail.workflowPackage ? "Regenerate draft" : "Create workflow"}
                  </Button>
                </div>
                <details className="generation-boundary technical-details">
                  <summary><span><LockKeyhole size={14} /> How updates are controlled</span></summary>
                  <p>Morph applies each revision as a reviewable version. Generation, checks, and publishing remain separate steps; the runtime Agent never receives execution authority.</p>
                </details>
              </Panel>

              <Panel padding={false} className="studio-artifact-panel">
                <div className="studio-artifact-toolbar">
                  <div className="studio-artifact-toolbar__copy">
                    <span className="section-kicker">Generated output</span>
                    <strong>Review what will run</strong>
                  </div>
                  <SegmentedControl
                    value={view}
                    onChange={setView}
                    ariaLabel="Studio artifact view"
                    options={[
                      { value: "graph", label: "Workflow graph", icon: <Route size={15} /> },
                      { value: "experience", label: "Experience", icon: <LayoutDashboard size={15} /> },
                      { value: "manifest", label: "Manifest", icon: <Code2 size={15} /> }
                    ]}
                  />
                </div>
                <div className="studio-artifact-content">
                  {view === "graph" ? <WorkflowGraph nodes={detail.workflowPackage?.nodes ?? []} onDraftRevision={draftNodeRevision} /> : null}
                  {view === "experience" ? <ExperiencePreview project={detail} /> : null}
                  {view === "manifest" ? (
                    <div className="manifest-view">
                      <div className="manifest-view__summary">
                        <PanelHeader title="Release manifest" description="Immutable artifact graph and compatibility hashes" icon={<FileCode2 size={18} />} />
                        <DefinitionList items={[
                          { label: "Workflow package", value: detail.workflowPackage ? `${detail.workflowPackage.name}@${detail.workflowPackage.version}` : "Not built" },
                          { label: "Capability locks", value: detail.workflowPackage?.capabilityLock.length ?? 0 },
                          { label: "Experience origin", value: detail.experienceArtifact ? "Reviewed built-in V1" : "Not built" },
                          { label: "Runtime SDK ABI", value: detail.experienceArtifact?.runtimeSdkAbi ?? "Not built" },
                          { label: "Release bundle", value: detail.releaseBundle ? compactId(detail.releaseBundle.id) : "Not published" }
                        ]} />
                      </div>
                      <pre>{JSON.stringify(workflowManifest, null, 2)}</pre>
                    </div>
                  ) : null}
                </div>
              </Panel>

              <div className="studio-next-action" aria-label="Recommended next action">
                <span className="studio-next-action__icon">
                  {detail.releaseBundle ? <CheckCircle2 size={18} /> : detail.testRun?.status === "passed" ? <PackageCheck size={18} /> : detail.workflowPackage ? <FlaskConical size={18} /> : <Sparkles size={18} />}
                </span>
                <div>
                  <small>Next step</small>
                  <strong>{detail.releaseBundle
                    ? "Try the published experience"
                    : detail.testRun?.status === "passed"
                      ? "Publish this checked version"
                      : detail.workflowPackage ? "Run the release checks" : "Create the first workflow draft"}</strong>
                </div>
                {detail.releaseBundle ? (
                  <Link className="button button--primary button--sm" to={`/runtime?bundle=${encodeURIComponent(detail.releaseBundle.id)}`}>
                    <Play size={14} /> Open in Runs
                  </Link>
                ) : detail.testRun?.status === "passed" ? (
                  <Button size="sm" variant="primary" onClick={() => void publish()} loading={busy === "publish"}>
                    <PackageCheck size={14} /> Publish
                  </Button>
                ) : detail.workflowPackage ? (
                  <Button size="sm" variant="primary" onClick={() => void runTests()} loading={busy === "test"}>
                    <Play size={14} /> Run checks
                  </Button>
                ) : (
                  <Button size="sm" variant="primary" onClick={() => instructionRef.current?.focus()}>
                    <Sparkles size={14} /> Add build guidance
                  </Button>
                )}
              </div>

              <section className="studio-lower-grid">
                <Panel>
                  <PanelHeader
                    title="Checks"
                    description="Replay the workflow without provider side effects."
                    icon={<FlaskConical size={18} />}
                    action={<StatusPill status={detail.testRun?.status ?? "not run"} />}
                  />
                  <details className="workflow-check-details" open={detail.testRun?.status !== "passed"}>
                    <summary>{detail.testRun?.status === "passed" ? `${testChecks.length} checks passed` : "Review check details"}</summary>
                    <div className="studio-check-list">
                      {testChecks.map((check) => (
                        <div key={check.name} className={`studio-check ${check.status === "passed" ? "is-passed" : ""}`}>
                          {check.status === "passed" ? <CheckCircle2 size={17} /> : <CircleDot size={17} />}
                          <div><strong>{check.name}</strong><span>{check.detail}</span></div>
                          <StatusPill status={check.status} />
                        </div>
                      ))}
                    </div>
                  </details>
                  <Button onClick={() => void runTests()} loading={busy === "test"} disabled={!detail.workflowPackage} className="full-width">
                    <Play size={15} /> Run checks
                  </Button>
                </Panel>

                <Panel className="publish-card">
                  <PanelHeader
                    title="Publish version"
                    description="Make this tested workflow and its interface available in Runs."
                    icon={<PackageCheck size={18} />}
                  />
                  <div className="publish-readiness">
                    {[
                      ["Workflow compiled", Boolean(detail.workflowPackage)],
                      ["Built-in Experience reviewed", Boolean(detail.experienceArtifact)],
                      ["Contract bound", Boolean(detail.interactionContract)],
                      ["Tests passed", detail.testRun?.status === "passed"]
                    ].map(([label, ready]) => (
                      <span key={String(label)} className={ready ? "is-ready" : ""}>
                        {ready ? <Check size={13} /> : <CircleDot size={13} />}{label}
                      </span>
                    ))}
                  </div>
                  {detail.releaseBundle ? (
                    <div className="released-bundle">
                      <CheckCircle2 size={20} />
                      <div><strong>Version active</strong><span>Published {formatDate(detail.releaseBundle.createdAt)}</span></div>
                    </div>
                  ) : null}
                  {detail.releaseBundle ? (
                    <Link className="button button--primary button--md full-width" to={`/runtime?bundle=${encodeURIComponent(detail.releaseBundle.id)}`}>
                      <Play size={15} /> Open in Runs
                    </Link>
                  ) : (
                    <Button
                      variant="primary"
                      className="full-width"
                      onClick={() => void publish()}
                      loading={busy === "publish"}
                      disabled={detail.testRun?.status !== "passed"}
                    >
                      <PackageCheck size={15} /> Publish version
                    </Button>
                  )}
                </Panel>
              </section>
            </>
          )}
        </div>
      </section>

      {showCreate ? (
        <div className="modal-shell" role="dialog" aria-modal="true" aria-labelledby="workflow-create-title">
          <button type="button" className="modal-shell__backdrop" onClick={() => setShowCreate(false)} aria-label="Close dialog" />
          <form className="modal-card modal-card--wide" onSubmit={(event) => void createProject(event)}>
            <div className="modal-card__header">
              <div><span className="eyebrow">Factory project</span><h2 id="workflow-create-title">Describe the task experience</h2><p>The brief becomes generation context, not executable authority.</p></div>
              <button type="button" className="icon-button" onClick={() => setShowCreate(false)} aria-label="Close"><X size={19} /></button>
            </div>
            <Field label="Project name" required>
              <input value={form.name} onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))} placeholder="Weekend trip planner" required />
            </Field>
            <Field label="Product brief" hint="Include user decisions, external effects and what counts as verified completion." required>
              <textarea value={form.brief} onChange={(event) => setForm((current) => ({ ...current, brief: event.target.value }))} rows={12} placeholder={tripBrief} required />
            </Field>
            {!form.brief ? (
              <div className="button-row">
                <button type="button" className="text-link text-link--button" onClick={() => setForm({ name: "Weekend trip planner", brief: tripBrief })}>
                  Use the trip template <ArrowRight size={13} />
                </button>
                <button type="button" className="text-link text-link--button" onClick={() => setForm({ name: "GitHub trend analyst", brief: githubBrief })}>
                  Use the GitHub template <ArrowRight size={13} />
                </button>
              </div>
            ) : null}
            <div className="brief-boundaries">
              <span><Boxes size={15} /> Published capabilities only</span>
              <span><UserRoundCheck size={15} /> Trusted approval for writes</span>
              <span><ShieldCheck size={15} /> Readback-defined completion</span>
            </div>
            <div className="modal-card__footer">
              <Button type="button" variant="ghost" onClick={() => setShowCreate(false)}>Cancel</Button>
              <Button type="submit" variant="primary" loading={busy === "create"}><Plus size={16} /> Create project</Button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
}

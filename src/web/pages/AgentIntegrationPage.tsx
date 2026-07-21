import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowRight,
  Bot,
  Check,
  CheckCircle2,
  CircleOff,
  Code2,
  Eye,
  Fingerprint,
  KeyRound,
  LockKeyhole,
  Network,
  PlayCircle,
  RefreshCw,
  ShieldCheck,
  Workflow
} from "lucide-react";
import { describeApiError, integrationApi, type AgentIntegrationStatus } from "@web/lib/api";
import { titleCase } from "@web/lib/format";
import {
  Button,
  DefinitionList,
  ErrorState,
  Field,
  LoadingState,
  PageHeader,
  Panel,
  PanelHeader,
  StatusPill
} from "@web/components/ui";

const fallbackStatus: AgentIntegrationStatus = {
  configured: false,
  buildTimeAdapter: {
    interfaceVersion: "1.0",
    configured: false,
    status: "reserved",
    runKinds: ["capability", "workflow", "experience", "distillation"]
  },
  runtimeGateway: {
    interfaceVersion: "1.0",
    decisionKinds: ["action_proposal", "handoff_request", "completion_proposal"],
    transport: "http",
    eventDelivery: "cursor_polling",
    auth: { taskCreation: "bootstrap_bearer", taskRuntime: "task_scoped_bearer" },
    endpointBase: "/api/v1/agent",
    approvalSurface: "/runtime?taskId={taskId}"
  },
  protocol: { name: "Morph Agent Runtime", version: "1.0", transport: "HTTPS + JSON" },
  authentication: {
    scheme: "Bearer",
    credentialType: "task-scoped Agent credential",
    scope: "one Agent task",
    header: "Authorization",
    taskScoped: true
  },
  runtime: {
    basePath: "/api/v1/agent",
    trustedHostPath: "/runtime?taskId={taskId}",
    taskIdPrefix: "task_"
  },
  message: "The Agent integration descriptor could not be loaded."
};

const defaultEndpoints = [
  { method: "GET", path: "/api/v1/integrations/agent", purpose: "Public integration descriptor", auth: "none" },
  { method: "POST", path: "/api/v1/agent/tasks", purpose: "Create a constrained Agent task", auth: "integration" },
  { method: "POST", path: "/api/v1/agent/tasks/{taskId}/token/refresh", purpose: "Reissue an expired task grant", auth: "integration" },
  { method: "GET", path: "/api/v1/agent/tasks/{taskId}/contract", purpose: "Read the immutable AgentExecutionContract", auth: "task" },
  { method: "GET", path: "/api/v1/agent/tasks/{taskId}/catalog", purpose: "Read the safe Capability projection", auth: "task" },
  { method: "GET", path: "/api/v1/agent/tasks/{taskId}/events", purpose: "Observe redacted task events", auth: "task" },
  { method: "POST", path: "/api/v1/agent/tasks/{taskId}/decisions", purpose: "Submit one structured proposal", auth: "task" },
  { method: "POST", path: "/api/v1/agent/tasks/{taskId}/trusted-surfaces/approval/open", purpose: "Resolve the trusted approval surface URL", auth: "task" },
  { method: "GET", path: "/api/v1/agent/tasks/{taskId}/receipt", purpose: "Read the terminal Receipt summary", auth: "task" }
];

function isValidTaskId(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(value);
}

export function AgentIntegrationPage() {
  const navigate = useNavigate();
  const [status, setStatus] = useState<AgentIntegrationStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [taskId, setTaskId] = useState("");
  const [taskIdError, setTaskIdError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setStatus(await integrationApi.getAgent());
    } catch (nextError) {
      setStatus(fallbackStatus);
      setError(describeApiError(nextError));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const current = status ?? fallbackStatus;
  const endpoints = current.endpoints?.length ? current.endpoints : defaultEndpoints;
  const protocolName = current.protocol?.name ?? "Morph Agent Runtime";
  const protocolVersion = current.protocol?.version ?? current.runtimeGateway.interfaceVersion;
  const agentCan = current.securityBoundary?.agentCan ?? [
    "Read its immutable execution contract",
    "Read an allowlisted Capability projection",
    "Submit one typed decision at a time",
    "Observe redacted events and Receipt summary"
  ];
  const agentCannot = current.securityBoundary?.agentCannot ?? [
    "Approve a consequential effect",
    "Receive provider credentials or adapter handles",
    "Issue or consume an execution Permit",
    "Declare its own result verified"
  ];
  const configuredCopy = useMemo(() => current.message ?? (current.configured
    ? "The external Agent protocol is active. Agent proposals still pass through Morph contracts, gates, approvals and independent verification."
    : "The descriptor is available, but the external Agent transport is not currently configured."), [current.configured, current.message]);

  function openTrustedRuntime(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const candidate = taskId.trim();
    if (!isValidTaskId(candidate)) {
      setTaskIdError("Enter a valid Morph task ID using letters, numbers, dots, colons, underscores or hyphens.");
      return;
    }
    setTaskIdError(null);
    navigate(`/runtime?taskId=${encodeURIComponent(candidate)}`);
  }

  return (
    <div className="page-stack agent-page">
      <PageHeader
        eyebrow="Agent"
        title="Connect your Agent."
        description="Your existing Agent can propose actions through Morph while approvals, provider effects, and verification remain under your control."
        actions={error ? <Button variant="secondary" onClick={() => void load()} disabled={loading}><RefreshCw size={16} /> Retry</Button> : undefined}
      />

      {error ? <ErrorState message={`${error} The documented protocol is shown below.`} compact /> : null}
      {loading ? <Panel><LoadingState label="Checking Agent integration…" /></Panel> : null}

      {!loading ? (
        <>
          <Panel className={`integration-status-hero ${current.configured ? "is-connected" : ""}`}>
            <div className="integration-status-hero__icon">
              {current.configured ? <CheckCircle2 size={27} /> : <CircleOff size={27} />}
            </div>
            <div className="integration-status-hero__copy">
              <span className="section-kicker">Runtime gateway</span>
              <h2>{current.configured ? "Gateway configured" : "Not configured"}</h2>
              <p>{configuredCopy}</p>
              <div className="integration-boundary-summary" aria-label="Agent authority flow">
                <span><Bot size={14} /> Agent proposes</span>
                <ArrowRight size={13} />
                <span><LockKeyhole size={14} /> You approve</span>
                <ArrowRight size={13} />
                <span><Fingerprint size={14} /> Morph verifies</span>
              </div>
            </div>
            <StatusPill status={current.configured ? "configured" : "not configured"} tone={current.configured ? "success" : "neutral"} />
          </Panel>

          <Panel className="agent-task-launcher">
            <div className="agent-task-launcher__intro">
              <span><PlayCircle size={22} /></span>
              <div>
                <span className="section-kicker">Trusted host handoff</span>
                <h2>Open an existing Agent task</h2>
                <p>Paste only the Morph task ID returned to your Agent. The browser does not need—and will never place—an Agent credential in the URL.</p>
              </div>
            </div>
            <form onSubmit={openTrustedRuntime} className="agent-task-launcher__form">
              <Field label="Morph task ID" hint={taskIdError ?? "Example: task_01J…"}>
                <div className="input-with-icon">
                  <Workflow size={15} />
                  <input
                    value={taskId}
                    onChange={(event) => {
                      setTaskId(event.target.value);
                      if (taskIdError) setTaskIdError(null);
                    }}
                    placeholder="task_…"
                    autoComplete="off"
                    spellCheck={false}
                    aria-label="Morph Agent task ID"
                    aria-invalid={Boolean(taskIdError)}
                  />
                </div>
              </Field>
              <Button type="submit" variant="primary" disabled={!taskId.trim()}>
                Open trusted runtime <ArrowRight size={15} />
              </Button>
            </form>
            <div className="agent-task-launcher__boundary">
              <ShieldCheck size={15} />
              <span>This handoff loads the user-facing Task projection. It does not execute an Agent decision or transfer Agent credentials to the browser.</span>
            </div>
          </Panel>

          <details className="agent-developer-details">
            <summary>
              <span><Code2 size={17} /> Integration details</span>
              <small>Protocol, permissions, authentication, and HTTP endpoints</small>
            </summary>
            <div className="agent-developer-details__content">
              <section className="integration-contract-grid">
                <Panel className="integration-contract-card">
                  <PanelHeader title="Protocol and authentication" description="Metadata required by an existing Agent client." icon={<Network size={18} />} action={<code>v{protocolVersion}</code>} />
                  <DefinitionList items={[
                    { label: "Protocol", value: protocolName },
                    { label: "Transport", value: titleCase(current.runtimeGateway.transport ?? current.protocol?.transport ?? "HTTPS + JSON") },
                    { label: "Event delivery", value: titleCase(current.runtimeGateway.eventDelivery ?? "cursor polling") },
                    { label: "Runtime base", value: <code>{current.runtimeGateway.endpointBase ?? current.runtime?.basePath ?? "/api/v1/agent"}</code> },
                    { label: "Task creation auth", value: titleCase(current.runtimeGateway.auth?.taskCreation ?? "bootstrap bearer") },
                    { label: "Task runtime auth", value: titleCase(current.runtimeGateway.auth?.taskRuntime ?? "task scoped bearer") },
                    { label: "Trusted host", value: <code>{current.runtimeGateway.approvalSurface ?? "/runtime?taskId={taskId}"}</code> },
                    { label: "Browser handoff", value: "Task ID only; no token" }
                  ]} />
                </Panel>

                <Panel className="integration-contract-card">
                  <PanelHeader title="Authority boundary" description="The Agent proposes; Morph owns every consequential transition." icon={<ShieldCheck size={18} />} />
                  <div className="agent-authority-columns">
                    <div>
                      <span className="section-kicker">Agent may</span>
                      {agentCan.map((item) => <span key={item}><Check size={13} /> {item}</span>)}
                    </div>
                    <div className="is-denied">
                      <span className="section-kicker">Agent never may</span>
                      {agentCannot.map((item) => <span key={item}><LockKeyhole size={13} /> {item}</span>)}
                    </div>
                  </div>
                  <div className="agent-trust-handoff">
                    <Eye size={16} />
                    <span>Approval previews and Receipt evidence are rendered by the Morph trusted host, not by Agent-controlled UI.</span>
                  </div>
                </Panel>
              </section>

              <Panel>
                <PanelHeader title="Runtime HTTP surface" description="Live V1 paths used by the external Agent protocol. Credentials are omitted." icon={<Code2 size={18} />} />
                <div className="endpoint-list endpoint-list--agent">
                  {endpoints.map((endpoint) => (
                    <div key={`${endpoint.method}:${endpoint.path}`}>
                      <span className={`http-method ${endpoint.method.toUpperCase() === "POST" ? "http-method--post" : ""}`}>{endpoint.method.toUpperCase()}</span>
                      <div><code>{endpoint.path}</code><small>{endpoint.purpose ?? "Morph Agent protocol endpoint"}</small></div>
                      <span className="endpoint-auth"><KeyRound size={12} /> {endpoint.auth === "none" ? "Public metadata" : endpoint.auth === "integration" ? "Integration scoped" : "Task scoped"}</span>
                    </div>
                  ))}
                </div>
              </Panel>
            </div>
          </details>
        </>
      ) : null}
    </div>
  );
}

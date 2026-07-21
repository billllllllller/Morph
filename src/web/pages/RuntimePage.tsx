import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  CheckCircle2,
  CircleDot,
  Fingerprint,
  LoaderCircle,
  LockKeyhole,
  PackageCheck,
  ReceiptText,
  RefreshCw,
  Route,
  ShieldCheck,
  Sparkles,
  Square,
  UserRoundCheck
} from "lucide-react";
import type { ApprovalRequest, Receipt, ReleaseBundle, TaskEvent, WorkflowProject } from "@shared/contracts";
import { apiRequest, describeApiError, taskApi, workflowApi, type RuntimeTaskDetail } from "@web/lib/api";
import { compactId, formatDate, shortHash, stringifyValue, titleCase } from "@web/lib/format";
import {
  Button,
  DefinitionList,
  EmptyState,
  ErrorState,
  LoadingState,
  PageHeader,
  Panel,
  PanelHeader,
  StatusPill,
  SuccessNotice
} from "@web/components/ui";

const EXPERIENCE_CHANNEL = "morph-experience";
const HOST_CHANNEL = "morph-host";
const EXPERIENCE_PROTOCOL = "1";
const EXPERIENCE_ACTION_IDS = new Set(["trip.submit", "github.discover"]);

function isValidTaskReference(value: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(value);
}

type FrameStatus = "idle" | "loading" | "awaiting-ready" | "ready" | "error";
type HostMessageType = "init" | "state" | "action-result";

interface ExperienceActionPayload {
  goal: string;
  input: Record<string, unknown>;
  constraints: Record<string, unknown>;
}

interface SafeExperienceState {
  state: string;
  result?: Record<string, unknown>;
  task?: {
    controllerStatus: string;
    outcomeStatus: string;
    currentNodeId?: string;
    pendingApproval: boolean;
    receipt?: {
      outcomeStatus: string;
      summary: string;
      evidence: Array<{ label: string; strength: string }>;
    };
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isSafeJsonValue(value: unknown, depth = 0, seen = new Set<object>()): boolean {
  if (depth > 8) return false;
  if (value === null || typeof value === "boolean" || typeof value === "string") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object") return false;
  if (seen.has(value)) return false;
  seen.add(value);

  if (Array.isArray(value)) {
    if (value.length > 100) return false;
    return value.every((item) => isSafeJsonValue(item, depth + 1, seen));
  }
  if (!isPlainRecord(value)) return false;
  const entries = Object.entries(value);
  if (entries.length > 100) return false;
  return entries.every(([key, item]) =>
    !["__proto__", "prototype", "constructor"].includes(key)
    && isSafeJsonValue(item, depth + 1, seen)
  );
}

function isExperienceActionPayload(value: unknown): value is ExperienceActionPayload {
  if (!isPlainRecord(value)) return false;
  const allowedKeys = new Set(["goal", "input", "constraints"]);
  if (Object.keys(value).some((key) => !allowedKeys.has(key))) return false;
  if (typeof value.goal !== "string" || !value.goal.trim() || value.goal.length > 2_000) return false;
  if (!isPlainRecord(value.input) || !isSafeJsonValue(value.input)) return false;
  if (!isPlainRecord(value.constraints) || !isSafeJsonValue(value.constraints)) return false;
  try {
    return JSON.stringify(value).length <= 64_000;
  } catch {
    return false;
  }
}

function normalizeActionProjection(payload: unknown): RuntimeTaskDetail {
  if (!isPlainRecord(payload)) throw new Error("Morph returned an invalid Experience action response.");
  const unwrapped = isPlainRecord(payload.data) ? payload.data : payload;
  const details = isPlainRecord(unwrapped.started) ? unwrapped.started : unwrapped;
  const taskValue = isPlainRecord(details.task) ? details.task : details;
  if (
    typeof taskValue.id !== "string"
    || typeof taskValue.controllerStatus !== "string"
    || typeof taskValue.outcomeStatus !== "string"
  ) {
    throw new Error("Morph returned an invalid task projection.");
  }

  const approvals = Array.isArray(details.approvals)
    ? details.approvals as ApprovalRequest[]
    : isPlainRecord(details.approval)
      ? [details.approval as unknown as ApprovalRequest]
      : [];
  const pendingApproval = isPlainRecord(details.pendingApproval)
    ? details.pendingApproval as unknown as ApprovalRequest
    : approvals.find((item) => item.status === "pending");
  const events = Array.isArray(details.events) ? details.events as TaskEvent[] : undefined;
  const receipt = isPlainRecord(details.receipt) ? details.receipt as unknown as Receipt : undefined;

  return {
    ...taskValue as unknown as RuntimeTaskDetail,
    approvals,
    ...(pendingApproval ? { pendingApproval } : {}),
    ...(events ? { events } : {}),
    ...(receipt ? { receipt } : {})
  };
}

function safeExperienceState(
  task: RuntimeTaskDetail | null,
  approval: ApprovalRequest | null,
  receipt: Receipt | null
): SafeExperienceState {
  if (!task) return { state: "ready" };
  const context = isPlainRecord(task.context) ? task.context : {};
  const nodeOutputs = isPlainRecord(context.nodeOutputs) ? context.nodeOutputs : {};
  const rawResult = nodeOutputs.result ?? nodeOutputs["analyze-repositories"];
  const result = isPlainRecord(rawResult) && isSafeJsonValue(rawResult) ? rawResult : undefined;
  return {
    state: task.controllerStatus,
    ...(result ? { result } : {}),
    task: {
      controllerStatus: task.controllerStatus,
      outcomeStatus: task.outcomeStatus,
      ...(task.currentNodeId ? { currentNodeId: task.currentNodeId } : {}),
      pendingApproval: Boolean(approval),
      ...(receipt ? {
        receipt: {
          outcomeStatus: receipt.outcomeStatus,
          summary: receipt.summary,
          evidence: receipt.evidence.map((item) => ({
            label: item.label,
            strength: item.strength
          }))
        }
      } : {})
    }
  };
}

function isTerminal(task: RuntimeTaskDetail): boolean {
  return task.controllerStatus === "stopped" || ["verified", "partially_verified", "unverified", "failed", "unknown", "cancelled"].includes(task.outcomeStatus);
}

function eventTone(type: string): "success" | "warning" | "danger" | "info" | "neutral" {
  const value = type.toLowerCase();
  if (value.includes("verified") || value.includes("completed") || value.includes("succeeded") || value.includes("approved")) return "success";
  if (value.includes("approval") || value.includes("waiting") || value.includes("unknown")) return "warning";
  if (value.includes("failed") || value.includes("rejected") || value.includes("denied")) return "danger";
  if (value.includes("started") || value.includes("running") || value.includes("created")) return "info";
  return "neutral";
}

function workflowTrustSummary(project?: WorkflowProject): { label: string; detail: string; tone: "success" | "warning" | "info" } {
  const text = `${project?.name ?? ""} ${project?.brief ?? ""}`.toLowerCase();
  if (text.includes("read-only") || text.includes("without any write") || text.includes("public repository")) {
    return { label: "Read-only", detail: "Runs without approval", tone: "success" };
  }
  if (text.includes("approval") || text.includes("calendar") || text.includes("external effect")) {
    return { label: "Approval required", detail: "Stops before external changes", tone: "warning" };
  }
  return { label: "Controlled", detail: "Effects follow the workflow contract", tone: "info" };
}

function EventTimeline({ events }: { events: TaskEvent[] }) {
  if (!events.length) {
    return <EmptyState icon={<Route size={22} />} title="Waiting for runtime events" description="Events will appear as the execution contract advances." />;
  }

  return (
    <div className="event-timeline">
      {events.map((event) => {
        const tone = eventTone(event.type);
        const payload = event.payload && typeof event.payload === "object" ? event.payload as Record<string, unknown> : {};
        const detail = typeof payload.message === "string"
          ? payload.message
          : typeof payload.summary === "string"
            ? payload.summary
            : Object.keys(payload).length
              ? Object.entries(payload).slice(0, 2).map(([key, value]) => `${titleCase(key)}: ${stringifyValue(value)}`).join(" · ")
              : "Runtime state updated";
        return (
          <div className={`event-item event-item--${tone}`} key={`${event.id}-${event.sequence}`}>
            <span className="event-item__marker">{tone === "success" ? <Check size={12} /> : <CircleDot size={11} />}</span>
            <div className="event-item__content">
              <div><strong>{titleCase(event.type.replaceAll(".", " "))}</strong><time>{formatDate(event.createdAt)}</time></div>
              <p>{detail}</p>
            </div>
            <span className="event-item__sequence">#{event.sequence}</span>
          </div>
        );
      })}
    </div>
  );
}

function TrustedApprovalCard({
  approval,
  busy,
  onDecision
}: {
  approval: ApprovalRequest;
  busy: boolean;
  onDecision: (decision: "approve" | "reject") => void;
}) {
  const previewEntries = Object.entries(approval.preview);
  const supportingKeys = new Set(["provider", "operation", "notes"]);
  const primaryEntries = previewEntries.filter(([key]) => !supportingKeys.has(key.toLowerCase()));
  const supportingEntries = previewEntries.filter(([key]) => supportingKeys.has(key.toLowerCase()));

  return (
    <div className="trusted-card trusted-card--approval">
      <div className="trusted-card__badge"><ShieldCheck size={15} /> Approval required</div>
      <div className="trusted-card__heading">
        <span><UserRoundCheck size={21} /></span>
        <div><h3>{approval.title}</h3><p>{approval.description}</p></div>
      </div>
      <div className="effect-preview">
        <span className="section-kicker">What will change</span>
        {primaryEntries.map(([key, value]) => (
          <div key={key}><span>{titleCase(key)}</span><strong>{stringifyValue(value)}</strong></div>
        ))}
      </div>
      <details className="approval-context-details technical-details">
        <summary><span>More context</span><small>Notes + binding</small></summary>
        <div className="approval-context-details__content">
          {supportingEntries.length ? (
            <div className="effect-preview effect-preview--supporting">
              {supportingEntries.map(([key, value]) => (
                <div key={key}><span>{titleCase(key)}</span><strong>{stringifyValue(value)}</strong></div>
              ))}
            </div>
          ) : null}
          <DefinitionList items={[
            { label: "Preview hash", value: <code>{shortHash(approval.previewHash)}</code> },
            { label: "Contract snapshot", value: <code>{shortHash(approval.snapshotHash)}</code> },
            { label: "Expires", value: formatDate(approval.expiresAt) }
          ]} />
        </div>
      </details>
      <div className="approval-warning">
        <LockKeyhole size={15} />
        <span>Approval binds this exact input, account, implementation and preview. Any relevant edit invalidates it.</span>
      </div>
      <div className="approval-actions">
        <Button variant="ghost" disabled={busy} onClick={() => onDecision("reject")}>Don’t allow</Button>
        <Button variant="success" loading={busy} onClick={() => onDecision("approve")}>
          <ShieldCheck size={16} /> Approve and continue
        </Button>
      </div>
    </div>
  );
}

function ReceiptCard({ receipt }: { receipt: Receipt }) {
  const verified = receipt.outcomeStatus === "verified" || receipt.outcomeStatus === "partially_verified";
  return (
    <div className={`trusted-card trusted-card--receipt ${verified ? "is-verified" : "is-final"}`}>
      <div className="trusted-card__badge"><Fingerprint size={15} /> {verified ? "Verified by Morph" : "Outcome recorded by Morph"}</div>
      <div className="receipt-heading">
        <span>{verified ? <CheckCircle2 size={24} /> : <AlertTriangle size={22} />}</span>
        <div><h3>{titleCase(receipt.outcomeStatus)}</h3><p>{receipt.summary}</p></div>
        <StatusPill status={receipt.outcomeStatus} />
      </div>
      <details className="receipt-evidence-details technical-details">
        <summary>
          <span><ShieldCheck size={14} /> Verification evidence</span>
          <small>{receipt.evidence.length} {receipt.evidence.length === 1 ? "item" : "items"}</small>
        </summary>
        <div className="receipt-evidence-details__content">
          <div className="evidence-list">
            {receipt.evidence.map((item) => (
              <div key={item.label}>
                <span className={`evidence-strength evidence-strength--${item.strength}`}><ShieldCheck size={12} /> {titleCase(item.strength)}</span>
                <div><strong>{item.label}</strong><span>{stringifyValue(item.value)}</span></div>
              </div>
            ))}
          </div>
          <DefinitionList items={[
            { label: "Receipt ID", value: compactId(receipt.id) },
            { label: "Invocations", value: receipt.invocationIds.length },
            { label: "Created", value: formatDate(receipt.createdAt) },
            { label: "Integrity", value: <code>{shortHash(receipt.integrity)}</code> }
          ]} />
        </div>
      </details>
    </div>
  );
}

export function RuntimePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTaskId = searchParams.get("taskId")?.trim() ?? "";
  const existingTaskMode = Boolean(requestedTaskId);
  const initialBundleIdRef = useRef(searchParams.get("bundle")?.trim() ?? "");
  const [bundles, setBundles] = useState<ReleaseBundle[]>([]);
  const [projects, setProjects] = useState<WorkflowProject[]>([]);
  const [selectedBundleId, setSelectedBundleId] = useState("");
  const [task, setTask] = useState<RuntimeTaskDetail | null>(null);
  const [events, setEvents] = useState<TaskEvent[]>([]);
  const [approval, setApproval] = useState<ApprovalRequest | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [frameStatus, setFrameStatus] = useState<FrameStatus>("idle");
  const [frameError, setFrameError] = useState<string | null>(null);
  const [frameVersion, setFrameVersion] = useState(0);
  const [taskLookupLoading, setTaskLookupLoading] = useState(existingTaskMode);
  const [taskLookupVersion, setTaskLookupVersion] = useState(0);

  const iframeRef = useRef<HTMLIFrameElement>(null);
  const pollingRef = useRef(false);
  const actionInFlightRef = useRef(false);
  const handledRequestIdsRef = useRef(new Set<string>());
  const trustedRailRef = useRef<HTMLElement>(null);
  const experienceColumnRef = useRef<HTMLDivElement>(null);
  const taskRef = useRef<RuntimeTaskDetail | null>(null);
  const approvalRef = useRef<ApprovalRequest | null>(null);
  const receiptRef = useRef<Receipt | null>(null);

  taskRef.current = task;
  approvalRef.current = approval;
  receiptRef.current = receipt;

  const selectedBundle = useMemo(
    () => bundles.find((bundle) => bundle.id === selectedBundleId),
    [bundles, selectedBundleId]
  );
  const projectById = useMemo(() => new Map(projects.map((project) => [project.id, project])), [projects]);
  const latestBundles = useMemo(() => {
    const seenProjects = new Set<string>();
    return bundles.filter((bundle) => {
      if (seenProjects.has(bundle.projectId)) return false;
      seenProjects.add(bundle.projectId);
      return true;
    });
  }, [bundles]);
  const selectedProject = selectedBundle ? projectById.get(selectedBundle.projectId) : undefined;
  const artifactId = selectedBundle?.experienceArtifactId ?? "";
  const iframeSrc = artifactId
    ? `/api/v1/experience-artifacts/${encodeURIComponent(artifactId)}/bundle`
    : "";

  const loadBundles = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [next, nextProjects] = await Promise.all([
        workflowApi.listReleaseBundles(),
        workflowApi.listProjects()
      ]);
      const candidates = next
        .filter((bundle) => bundle.status === "active")
        .sort((left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime());
      const availability = await Promise.all(candidates.map(async (bundle) => {
        try {
          const response = await fetch(`/api/v1/experience-artifacts/${encodeURIComponent(bundle.experienceArtifactId)}/bundle`, {
            cache: "no-store"
          });
          await response.body?.cancel();
          return response.ok;
        } catch {
          return false;
        }
      }));
      const active = candidates.filter((_, index) => availability[index]);
      setBundles(active);
      setProjects(nextProjects);
      setSelectedBundleId((current) => {
        if (active.some((bundle) => bundle.id === current)) return current;
        const requestedBundleId = initialBundleIdRef.current;
        if (requestedBundleId && active.some((bundle) => bundle.id === requestedBundleId)) return requestedBundleId;
        return active[0]?.id ?? "";
      });
    } catch (nextError) {
      setError(describeApiError(nextError));
      setBundles([]);
      setProjects([]);
      setSelectedBundleId("");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadBundles();
  }, [loadBundles]);

  useEffect(() => {
    if (task?.releaseBundleId && bundles.some((bundle) => bundle.id === task.releaseBundleId)) {
      setSelectedBundleId(task.releaseBundleId);
    }
  }, [bundles, task?.releaseBundleId]);

  useEffect(() => {
    handledRequestIdsRef.current.clear();
    actionInFlightRef.current = false;
    setFrameError(null);
    setFrameStatus(artifactId ? "loading" : "idle");
  }, [artifactId, frameVersion]);

  useEffect(() => {
    if (!artifactId || frameStatus === "ready" || frameStatus === "error") return;
    const timeout = window.setTimeout(() => {
      setFrameError("The Experience loaded but did not complete the Morph protocol handshake.");
      setFrameStatus("error");
    }, 12_000);
    return () => window.clearTimeout(timeout);
  }, [artifactId, frameStatus, frameVersion]);

  const postToExperience = useCallback((
    type: HostMessageType,
    payload: Record<string, unknown>,
    requestId?: string
  ) => {
    const target = iframeRef.current?.contentWindow;
    if (!target || !artifactId) return;
    let outboundPayload = payload;
    let actionResultFields: Record<string, unknown> = {};
    if (type === "action-result" && typeof payload.ok === "boolean") {
      const { ok, error: actionError, ...safePayload } = payload;
      outboundPayload = safePayload;
      actionResultFields = {
        ok,
        ...(isPlainRecord(actionError) ? { error: actionError } : {})
      };
    }
    // A script-only sandbox has an opaque origin, so targetOrigin must be "*";
    // the dedicated WindowProxy and artifact envelope provide the binding.
    target.postMessage({
      channel: HOST_CHANNEL,
      protocol: EXPERIENCE_PROTOCOL,
      artifactId,
      type,
      ...(requestId ? { requestId } : {}),
      ...actionResultFields,
      payload: outboundPayload
    }, "*");
  }, [artifactId]);

  const refreshTask = useCallback(async (taskId: string) => {
    if (pollingRef.current) return;
    pollingRef.current = true;
    try {
      const [nextTask, nextEvents] = await Promise.all([
        taskApi.get(taskId),
        taskApi.events(taskId, 0)
      ]);
      setTask(nextTask);
      setEvents((current) => {
        const embedded = nextTask.events ?? [];
        const merged = [...current, ...nextEvents, ...embedded];
        return [...new globalThis.Map(merged.map((event) => [`${event.id}-${event.sequence}`, event])).values()]
          .sort((a, b) => a.sequence - b.sequence);
      });

      const embeddedApprovals = [nextTask.pendingApproval, ...(nextTask.approvals ?? [])].filter(Boolean) as ApprovalRequest[];
      const pending = embeddedApprovals.find((item) => item.status === "pending") ?? null;
      setApproval(pending);

      if (nextTask.receipt) setReceipt(nextTask.receipt);
      if (nextTask.receiptId && !nextTask.receipt) {
        const receipts = await taskApi.receipts(taskId);
        setReceipt(receipts[0] ?? null);
      }
      taskRef.current = nextTask;
      approvalRef.current = pending;
    } catch (nextError) {
      setError(describeApiError(nextError));
    } finally {
      pollingRef.current = false;
    }
  }, []);

  useEffect(() => {
    if (!existingTaskMode) {
      setTaskLookupLoading(false);
      return;
    }

    taskRef.current = null;
    approvalRef.current = null;
    receiptRef.current = null;
    setTask(null);
    setEvents([]);
    setApproval(null);
    setReceipt(null);
    setNotice(null);

    if (!isValidTaskReference(requestedTaskId)) {
      setTaskLookupLoading(false);
      setError("The taskId query parameter is not a valid Morph task reference.");
      return;
    }

    let active = true;
    setTaskLookupLoading(true);
    setError(null);
    void (async () => {
      try {
        const [nextTask, nextEvents] = await Promise.all([
          taskApi.get(requestedTaskId),
          taskApi.events(requestedTaskId, 0)
        ]);
        if (!active) return;
        const nextApproval = nextTask.pendingApproval
          ?? nextTask.approvals?.find((item) => item.status === "pending")
          ?? null;
        let nextReceipt = nextTask.receipt ?? null;
        if (nextTask.receiptId && !nextReceipt) {
          const receipts = await taskApi.receipts(requestedTaskId);
          if (!active) return;
          nextReceipt = receipts[0] ?? null;
        }
        taskRef.current = nextTask;
        approvalRef.current = nextApproval;
        receiptRef.current = nextReceipt;
        setTask(nextTask);
        setEvents([...nextEvents, ...(nextTask.events ?? [])]
          .filter((event, index, all) => all.findIndex((candidate) => candidate.id === event.id && candidate.sequence === event.sequence) === index)
          .sort((a, b) => a.sequence - b.sequence));
        setApproval(nextApproval);
        setReceipt(nextReceipt);
      } catch (nextError) {
        if (active) setError(describeApiError(nextError));
      } finally {
        if (active) setTaskLookupLoading(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [existingTaskMode, requestedTaskId, taskLookupVersion]);

  const runExperienceAction = useCallback(async (
    actionId: string,
    requestId: string,
    payload: ExperienceActionPayload
  ) => {
    if (!selectedBundle || selectedBundle.experienceArtifactId !== artifactId) return;
    if (handledRequestIdsRef.current.has(requestId)) {
      postToExperience("action-result", {
        ok: false,
        error: { code: "DUPLICATE_REQUEST", message: "This Experience request was already handled." }
      }, requestId);
      return;
    }
    handledRequestIdsRef.current.add(requestId);
    if (handledRequestIdsRef.current.size > 512) {
      const oldest = handledRequestIdsRef.current.values().next().value as string | undefined;
      if (oldest) handledRequestIdsRef.current.delete(oldest);
    }

    if (actionInFlightRef.current || taskRef.current) {
      postToExperience("action-result", {
        ok: false,
        error: { code: "TASK_ACTIVE", message: "Finish or reset the current task before starting another." }
      }, requestId);
      return;
    }

    actionInFlightRef.current = true;
    setBusy("experience-action");
    setError(null);
    setNotice(null);
    setEvents([]);
    setApproval(null);
    setReceipt(null);
    try {
      const response = await apiRequest<unknown>(`/experience-artifacts/${encodeURIComponent(artifactId)}/actions`, {
        method: "POST",
        body: JSON.stringify({
          releaseBundleId: selectedBundle.id,
          actionId,
          requestId,
          payload
        })
      });
      const nextTask = normalizeActionProjection(response);
      const nextApproval = nextTask.pendingApproval
        ?? nextTask.approvals?.find((item) => item.status === "pending")
        ?? null;
      const nextReceipt = nextTask.receipt ?? null;
      taskRef.current = nextTask;
      approvalRef.current = nextApproval;
      receiptRef.current = nextReceipt;
      setTask(nextTask);
      setEvents(nextTask.events ?? []);
      setApproval(nextApproval);
      setReceipt(nextReceipt);
      const recoverableUrl = new URL(window.location.href);
      recoverableUrl.searchParams.set("taskId", nextTask.id);
      recoverableUrl.searchParams.set("bundle", selectedBundle.id);
      window.history.replaceState(window.history.state, "", `${recoverableUrl.pathname}${recoverableUrl.search}${recoverableUrl.hash}`);
      setNotice(nextTask.controllerStatus === "waiting_for_approval"
        ? "Your plan is ready. Review the exact external change before Morph continues."
        : "The read-only workflow completed. Morph verified the result and created a receipt.");
      postToExperience("action-result", {
        ok: true,
        ...safeExperienceState(nextTask, nextApproval, nextReceipt)
      }, requestId);
      await refreshTask(nextTask.id);
    } catch (nextError) {
      const message = describeApiError(nextError);
      setError(message);
      postToExperience("action-result", {
        ok: false,
        error: { code: "EXPERIENCE_ACTION_FAILED", message }
      }, requestId);
    } finally {
      actionInFlightRef.current = false;
      setBusy(null);
    }
  }, [artifactId, postToExperience, refreshTask, selectedBundle]);

  useEffect(() => {
    if (!artifactId) return;
    const handleMessage = (event: MessageEvent<unknown>) => {
      const source = iframeRef.current?.contentWindow;
      if (!source || event.source !== source || !isPlainRecord(event.data)) return;
      const message = event.data;
      if (
        message.channel !== EXPERIENCE_CHANNEL
        || message.protocol !== EXPERIENCE_PROTOCOL
        || message.artifactId !== artifactId
        || (message.type !== "ready" && message.type !== "action")
      ) return;

      if (message.type === "ready") {
        setFrameError(null);
        setFrameStatus("ready");
        postToExperience("init", { releaseBundleId: selectedBundleId, state: "ready" });
        postToExperience("state", safeExperienceState(taskRef.current, approvalRef.current, receiptRef.current) as unknown as Record<string, unknown>);
        return;
      }

      if (
        typeof message.actionId !== "string"
        || !EXPERIENCE_ACTION_IDS.has(message.actionId)
        || typeof message.requestId !== "string"
        || !/^[A-Za-z0-9._:-]{1,128}$/.test(message.requestId)
        || !isExperienceActionPayload(message.payload)
      ) return;
      void runExperienceAction(message.actionId, message.requestId, message.payload);
    };
    window.addEventListener("message", handleMessage);
    return () => window.removeEventListener("message", handleMessage);
  }, [artifactId, postToExperience, runExperienceAction, selectedBundleId]);

  useEffect(() => {
    if (frameStatus !== "ready") return;
    postToExperience("state", safeExperienceState(task, approval, receipt) as unknown as Record<string, unknown>);
  }, [approval, frameStatus, postToExperience, receipt, task]);

  useEffect(() => {
    if (!approval) return;
    const frame = window.requestAnimationFrame(() => {
      trustedRailRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [approval?.id]);

  useEffect(() => {
    if (!receipt) return;
    const frame = window.requestAnimationFrame(() => {
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [receipt?.id]);

  useEffect(() => {
    if (!task || isTerminal(task)) return;
    const interval = window.setInterval(() => void refreshTask(task.id), 1500);
    return () => window.clearInterval(interval);
  }, [task, refreshTask]);

  async function decideApproval(decision: "approve" | "reject") {
    if (!task || !approval) return;
    setBusy("approval");
    setError(null);
    try {
      const next = await taskApi.decideApproval(task.id, approval, decision);
      setTask(next);
      setApproval(null);
      setNotice(decision === "approve"
        ? "Approval recorded against the exact effect snapshot. Execution may continue."
        : "Effect rejected. No provider write was authorized.");
      await refreshTask(task.id);
    } catch (nextError) {
      setError(describeApiError(nextError));
    } finally {
      setBusy(null);
    }
  }

  async function cancelTask() {
    if (!task) return;
    setBusy("cancel");
    try {
      const next = await taskApi.cancel(task.id);
      setTask(next);
      setApproval(null);
      setNotice("Task cancellation requested. Completed external effects remain visible in the receipt.");
    } catch (nextError) {
      setError(describeApiError(nextError));
    } finally {
      setBusy(null);
    }
  }

  function resetRun() {
    taskRef.current = null;
    approvalRef.current = null;
    receiptRef.current = null;
    setTask(null);
    setEvents([]);
    setApproval(null);
    setReceipt(null);
    setNotice(null);
    setError(null);
    setFrameVersion((current) => current + 1);
    setSearchParams(selectedBundleId ? { bundle: selectedBundleId } : {}, { replace: true });
  }

  function chooseBundle(bundleId: string) {
    setSelectedBundleId(bundleId);
    const nextSearchParams = new URLSearchParams(searchParams);
    nextSearchParams.set("bundle", bundleId);
    setSearchParams(nextSearchParams, { replace: true });
    window.requestAnimationFrame(() => {
      if (window.matchMedia("(max-width: 980px)").matches) {
        experienceColumnRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    });
  }

  const progressSteps = useMemo(() => {
    const status = task?.controllerStatus;
    const outcome = task?.outcomeStatus;
    return [
      { label: "Contract", done: Boolean(task), active: !task },
      { label: "Read context", done: Boolean(task) && !["initializing", "ready"].includes(status ?? ""), active: status === "running" },
      { label: "Review", done: Boolean(task && (task.mode === "agent"
        ? task.approvalIds.length > 0
        : !["waiting_for_input", "waiting_for_approval"].includes(status ?? ""))), active: status === "waiting_for_input" || status === "waiting_for_approval" },
      { label: "Verify", done: outcome === "verified" || outcome === "partially_verified", active: status === "verifying" },
      { label: "Receipt", done: Boolean(receipt), active: Boolean(task && !isTerminal(task) && outcome && outcome !== "pending" && !receipt) }
    ];
  }, [task, receipt]);

  const terminalWithoutReceipt = Boolean(task && isTerminal(task) && !receipt);
  const handoffRequested = task?.stopReason === "agent_handoff_requested";
  const selectedTrust = workflowTrustSummary(selectedProject);
  const receiptVerified = Boolean(receipt && (receipt.outcomeStatus === "verified" || receipt.outcomeStatus === "partially_verified"));
  const receiptPageTitle = receiptVerified
    ? "Workflow completed."
    : receipt?.outcomeStatus === "cancelled" ? "Workflow stopped." : receipt ? "Workflow finished with an issue." : "";

  return (
    <div className="page-stack runtime-page">
      <PageHeader
        eyebrow="Runs"
        title={receipt
          ? receiptPageTitle
          : existingTaskMode
          ? task ? task.mode === "agent" ? "Review this Agent run." : "Review this workflow run." : "Open an existing run."
          : task ? "Follow this workflow as it runs." : "Run a published workflow."}
        description={receipt
          ? receiptVerified
            ? "Morph checked what happened and bound the result to a verifiable receipt."
            : "Morph recorded the final outcome without claiming the requested effect succeeded."
          : existingTaskMode
          ? task?.mode === "agent"
            ? "Review the Agent's proposal, approve exact effects, and inspect the verified result without exposing Agent credentials to the browser."
            : "Review the workflow's current state, approvals, and verified result."
          : task
            ? "Morph keeps every external effect visible and asks for approval when it matters."
            : "Choose a workflow, use its interface, and review any external change before Morph executes it."}
        actions={task ? (
          <div className="button-row">
            <Button variant="ghost" onClick={resetRun}><ArrowLeft size={16} /> {existingTaskMode ? "Exit task" : "New run"}</Button>
            {!isTerminal(task) ? <Button variant="danger" loading={busy === "cancel"} onClick={() => void cancelTask()}><Square size={14} /> Cancel</Button> : null}
          </div>
        ) : existingTaskMode ? (
          <div className="button-row">
            <Button variant="ghost" onClick={resetRun}><ArrowLeft size={16} /> Back to Runtime</Button>
            <Button variant="secondary" onClick={() => setTaskLookupVersion((current) => current + 1)} disabled={taskLookupLoading}><RefreshCw size={16} /> Retry task</Button>
          </div>
        ) : (
          error ? <Button variant="secondary" onClick={() => void loadBundles()} disabled={loading}><RefreshCw size={16} /> Retry</Button> : undefined
        )}
      />

      {error ? <ErrorState message={error} compact /> : null}
      {notice ? <SuccessNotice>{notice}</SuccessNotice> : null}

      {taskLookupLoading ? (
        <Panel className="agent-task-loading-panel"><LoadingState label="Loading trusted Task projection…" /></Panel>
      ) : !task && existingTaskMode ? (
        <Panel className="agent-task-loading-panel">
          <EmptyState icon={<Route size={24} />} title="Task not available" description="Check the Morph task ID, then retry. Agent credentials should never be pasted into this page." />
        </Panel>
      ) : !task ? (
        <div className="runtime-journey" aria-label="Workflow run stages">
          {[
            ["Choose", "Published workflow", Boolean(selectedBundle)],
            ["Configure", "Generated interface", false],
            ["Approve", "Only when needed", false],
            ["Verify", "Evidence + receipt", false]
          ].map(([label, detail, done], index) => (
            <div key={String(label)} className={`${done ? "is-done" : ""} ${index === (selectedBundle ? 1 : 0) ? "is-active" : ""}`}>
              <span>{done ? <Check size={12} /> : index + 1}</span>
              <div><strong>{label}</strong><small>{detail}</small></div>
              {index < 3 ? <i /> : null}
            </div>
          ))}
        </div>
      ) : (
        receipt ? (
          <Panel className="runtime-outcome-header">
            <span className={`runtime-outcome-header__icon ${receiptVerified ? "is-verified" : "is-final"}`}>
              {receiptVerified ? <CheckCircle2 size={22} /> : <AlertTriangle size={21} />}
            </span>
            <div>
              <span className="section-kicker">{receiptVerified ? "Verified result" : "Final outcome"}</span>
              <h2>{receipt.summary}</h2>
              <small>{task.mode === "agent" ? "Agent run" : selectedProject?.name ?? "Workflow run"} · {compactId(task.id)}</small>
            </div>
            <StatusPill status={receipt.outcomeStatus} />
          </Panel>
        ) : (
          <>
            <Panel className="runtime-session-bar">
              <div className="runtime-session-bar__main">
                <span className={`runtime-live-dot ${isTerminal(task) ? "is-stopped" : ""}`} />
                <div>
                  <strong>{task.mode === "agent" ? "Agent run" : selectedProject?.name ?? "Workflow run"}</strong>
                  <span>{compactId(task.id)} · revision {task.contractRevision}</span>
                </div>
              </div>
              <div className="runtime-session-bar__status">
                <StatusPill status={task.controllerStatus} />
                <StatusPill status={task.outcomeStatus} />
              </div>
            </Panel>

            <div className="runtime-progress" aria-label="Task progress">
              {progressSteps.map((step, index) => (
                <div key={step.label} className={`${step.done ? "is-done" : ""} ${step.active ? "is-active" : ""}`}>
                  <span>{step.done ? <Check size={12} /> : index + 1}</span><strong>{step.label}</strong>
                  {index < progressSteps.length - 1 ? <i /> : null}
                </div>
              ))}
            </div>
          </>
        )
      )}

      {!existingTaskMode || task ? <section className={`runtime-workspace ${!task ? "runtime-workspace--launch" : ""} ${approval ? "has-pending-approval" : ""} ${receipt ? "has-receipt" : ""}`}>
        {!task ? (
          <Panel className="runtime-launch-picker">
            <PanelHeader title="Choose a workflow" description="Latest published version" icon={<PackageCheck size={18} />} />
            {loading ? (
              <LoadingState label="Loading workflows…" />
            ) : latestBundles.length ? (
              <div className="bundle-selector bundle-selector--stacked">
                {latestBundles.map((bundle) => {
                  const project = projectById.get(bundle.projectId);
                  const trust = workflowTrustSummary(project);
                  return (
                    <label className={`bundle-option ${bundle.id === selectedBundleId ? "is-selected" : ""}`} key={bundle.id}>
                      <input type="radio" name="bundle" value={bundle.id} checked={bundle.id === selectedBundleId} onChange={() => chooseBundle(bundle.id)} />
                      <span className="bundle-option__mark">{bundle.id === selectedBundleId ? <Check size={14} /> : null}</span>
                      <span className="bundle-option__main">
                        <strong>{project?.name ?? "Published workflow"}</strong>
                        <small>Published {formatDate(bundle.createdAt)}</small>
                        <span className={`bundle-option__trust bundle-option__trust--${trust.tone}`}><ShieldCheck size={12} /> {trust.label}</span>
                        {project?.brief ? <span className="bundle-option__brief">{project.brief}</span> : null}
                      </span>
                    </label>
                  );
                })}
              </div>
            ) : (
              <EmptyState
                icon={<PackageCheck size={24} />}
                title="No published workflows"
                description="Build, check, and publish a workflow before starting a run."
                action={<Link className="button button--primary button--sm" to="/workflows">Open Workflow Studio</Link>}
              />
            )}
          </Panel>
        ) : null}
        <div ref={experienceColumnRef} className="generated-experience-column">
          {task?.mode === "agent" ? (
            <Panel className="agent-task-observer">
              <div className="agent-task-observer__hero">
                <span><Route size={23} /></span>
                <div>
                  <span className="section-kicker">External Agent task</span>
                  <h2>{handoffRequested ? "The Agent handed this run back to you." : "Proposals arrive here as controlled runtime state."}</h2>
                  <p>{handoffRequested
                    ? "No external action was executed. Review the handoff reason or return to the Agent with more context."
                    : "The Agent may observe its scoped contract and submit typed proposals. This trusted host owns approval, cancellation and verified evidence."}</p>
                </div>
                <StatusPill status={task.mode === "agent" ? "agent mode" : task.mode} tone="info" />
              </div>
              <div className="agent-task-observer__boundary">
                <span><Check size={13} /> Agent proposes</span>
                <span><Check size={13} /> You approve external changes here</span>
                <span><Check size={13} /> Morph verifies the result</span>
              </div>
              <div className="agent-task-observer__state">
                <span>Current state</span>
                <strong>{task.currentNodeId
                  ? titleCase(task.currentNodeId)
                  : handoffRequested ? "Agent requested a user handoff" : terminalWithoutReceipt ? "Run ended" : "Waiting for Agent proposal"}</strong>
              </div>
            </Panel>
          ) : (
          <Panel padding={false} className="generated-experience-card sandbox-experience-card">
            <div className="generated-surface-label">
              <span><Sparkles size={14} /> {selectedProject?.name ?? "Workflow interface"}</span>
              <span className="sandbox-isolation-badge"><LockKeyhole size={13} /> Sandboxed workflow UI</span>
            </div>

            {!task && selectedProject ? (
              <div className="runtime-selected-context">
                <div><span className="section-kicker">Configure</span><strong>Tell this workflow what you need</strong></div>
                <span className={`runtime-selected-context__trust runtime-selected-context__trust--${selectedTrust.tone}`}>
                  <ShieldCheck size={13} />
                  <span><strong>{selectedTrust.label}</strong><small>{selectedTrust.detail}</small></span>
                </span>
              </div>
            ) : null}

            {selectedBundle && artifactId ? (
              <div className="experience-frame-shell">
                <div className="experience-frame-meta">
                  <div>
                    <span className={`experience-frame-dot experience-frame-dot--${frameStatus}`} />
                    <strong>{frameStatus === "ready" ? "Ready" : frameStatus === "error" ? "Interface unavailable" : "Loading interface"}</strong>
                  </div>
                  <span>Published version</span>
                </div>
                <div className="experience-frame-viewport" aria-busy={frameStatus !== "ready"}>
                  <iframe
                    key={`${artifactId}:${frameVersion}`}
                    ref={iframeRef}
                    className="experience-frame"
                    src={iframeSrc}
                    sandbox="allow-scripts"
                    referrerPolicy="no-referrer"
                    title={`Sandboxed Morph Experience ${artifactId}`}
                    onLoad={() => setFrameStatus((current) => current === "ready" ? current : "awaiting-ready")}
                    onError={() => {
                      setFrameError("The Experience artifact could not be loaded.");
                      setFrameStatus("error");
                    }}
                  />

                  {frameStatus === "loading" || frameStatus === "awaiting-ready" ? (
                    <div className="experience-frame-overlay" role="status">
                      <span><LoaderCircle size={24} className="spin" /></span>
                      <strong>{frameStatus === "loading" ? "Loading workflow interface…" : "Preparing secure preview…"}</strong>
                      <p>Morph is getting the published experience ready.</p>
                    </div>
                  ) : null}

                  {frameStatus === "error" ? (
                    <div className="experience-frame-overlay experience-frame-overlay--error" role="alert">
                      <span><AlertTriangle size={24} /></span>
                      <strong>Experience unavailable</strong>
                      <p>{frameError ?? "The artifact did not complete the Morph protocol handshake."}</p>
                      <Button size="sm" variant="secondary" onClick={() => setFrameVersion((current) => current + 1)}><RefreshCw size={14} /> Retry artifact</Button>
                    </div>
                  ) : null}
                </div>
                <details className="runtime-security-details">
                  <summary><span><ShieldCheck size={14} /> Security details</span></summary>
                  <div>
                    <span>Requests are bound to this published interface and its allowlisted actions.</span>
                    <span>The preview cannot approve effects, call providers directly, or access Morph's trusted session.</span>
                  </div>
                </details>
              </div>
            ) : (
              <div className="experience-frame-empty">
                <EmptyState icon={<PackageCheck size={24} />} title="Select a published Experience" description="A verified artifact will load here without same-origin, forms, popup or navigation privileges." />
              </div>
            )}
          </Panel>
          )}

          {task ? (
            <Panel>
              <PanelHeader title="Run activity" description="A concise outcome first; the full event log stays available below." icon={<Route size={18} />} action={<Button size="sm" variant="ghost" onClick={() => void refreshTask(task.id)}><RefreshCw size={14} /> Refresh</Button>} />
              <div className="run-activity-summary">
                <span><Route size={17} /></span>
                <div>
                  <strong>{receipt
                    ? receiptVerified ? "Run completed and verified" : `Run finished ${titleCase(receipt.outcomeStatus)}`
                    : handoffRequested ? "Agent requested a handoff"
                      : terminalWithoutReceipt ? `Run ended ${titleCase(task.outcomeStatus)}` : "Run in progress"}</strong>
                  <p>{receipt
                    ? receiptVerified ? "Morph checked the provider result and produced evidence." : "Morph recorded the outcome without claiming the external effect succeeded."
                    : handoffRequested ? "No external effect was requested or executed." : "Morph is recording each controlled transition."}</p>
                </div>
              </div>
              <details className="runtime-event-details technical-details">
                <summary><span>Developer event log</span><small>{events.length} events</small></summary>
                <div className="runtime-event-details__content"><EventTimeline events={events} /></div>
              </details>
            </Panel>
          ) : null}
        </div>

        {task ? <aside ref={trustedRailRef} className="trusted-runtime-column" tabIndex={-1}>
          <div className="trusted-rail-heading"><ShieldCheck size={16} /><span>Morph trusted surfaces</span></div>
          {approval ? (
            <TrustedApprovalCard approval={approval} busy={busy === "approval"} onDecision={(decision) => void decideApproval(decision)} />
          ) : task?.controllerStatus === "waiting_for_approval" ? (
            <Panel><LoadingState label="Loading effect preview…" /></Panel>
          ) : (
            <Panel className="trust-status-card">
              <div className="trust-status-card__icon"><ShieldCheck size={22} /></div>
              <h3>{receipt
                ? receiptVerified ? "Execution verified" : titleCase(receipt.outcomeStatus)
                : terminalWithoutReceipt ? handoffRequested ? "Handoff requested" : titleCase(task.outcomeStatus)
                  : task ? "No approval pending" : "Host-controlled trust boundary"}</h3>
              <p>{receipt
                ? receiptVerified ? "The verifier produced integrity-bound evidence below." : "The run ended without a successful external effect. Its final status is recorded below."
                : terminalWithoutReceipt
                  ? handoffRequested ? "The Agent stopped without requesting an external effect." : "This run ended without a verified receipt."
                : task
                  ? "Morph will open an approval request here before any consequential effect."
                  : "The sandbox can request a workflow, but it cannot approve effects or call a provider directly."}</p>
              {!terminalWithoutReceipt ? <div className="trust-status-list">
                <span><Check size={13} /> {task?.mode === "agent" ? "Agent cannot decide approval" : "Approval stays outside iframe"}</span>
                <span><Check size={13} /> Single-use permit stays server-side</span>
                <span><Check size={13} /> {receipt && !receiptVerified ? "Rejected effects were not executed" : "Receipt comes from readback"}</span>
              </div> : null}
            </Panel>
          )}

          {receipt ? <ReceiptCard receipt={receipt} /> : !isTerminal(task) ? (
            <Panel className="receipt-placeholder">
              <span><ReceiptText size={21} /></span>
              <div><strong>Verification</strong><p>Morph will show evidence here after checking what actually happened.</p></div>
            </Panel>
          ) : null}

          {task ? (
            <details className="runtime-contract-details technical-details">
              <summary><span><Fingerprint size={14} /> Run contract</span><small>Immutable</small></summary>
              <div className="runtime-contract-details__content">
                <DefinitionList items={[
                  { label: "Mode", value: titleCase(task.mode) },
                  { label: "Revision", value: task.contractRevision },
                  { label: "Contract hash", value: <code>{shortHash(task.contractHash)}</code> },
                  { label: task.mode === "agent" ? "Authority" : "Release bundle", value: task.mode === "agent" ? "Proposal only" : compactId(task.releaseBundleId ?? selectedBundleId) }
                ]} />
              </div>
            </details>
          ) : null}
        </aside> : null}
      </section> : null}
    </div>
  );
}

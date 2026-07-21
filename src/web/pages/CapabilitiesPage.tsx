import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useSearchParams } from "react-router-dom";
import {
  ArrowRight,
  Braces,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleDot,
  FileJson,
  FileSearch,
  Fingerprint,
  FlaskConical,
  Gauge,
  Import,
  Network,
  PackageCheck,
  Plus,
  ScanSearch,
  ShieldCheck,
  Sparkles,
  UploadCloud,
  X
} from "lucide-react";
import type {
  CapabilityDefinition,
  CapabilityPackage,
  CapabilitySource,
  RegistryEntry,
  ValidationRun
} from "@shared/contracts";
import { capabilityApi, describeApiError, type CapabilityGeneration } from "@web/lib/api";
import { compactId, formatDate, shortHash, titleCase } from "@web/lib/format";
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

type CapabilityTab = "sources" | "registry";

const openApiStarter = `openapi: 3.0.3
info:
  title: Calendar API
  version: 1.0.0
  x-morph-provider: example-calendar
servers:
  - url: https://calendar.example.com
paths:
  /calendars/{calendarId}/events:
    parameters:
      - name: calendarId
        in: path
        required: true
        schema: { type: string, default: primary }
    post:
      operationId: calendar.create_event
      summary: Create calendar event
      x-morph-risk: reversible_write
      x-morph-verification-capability: calendar.get_event
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: '#/components/schemas/CreateEventInput'
      responses:
        '201':
          description: Event created
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Event'
  /calendars/{calendarId}/events/{eventId}:
    parameters:
      - name: calendarId
        in: path
        required: true
        schema: { type: string, default: primary }
      - name: eventId
        in: path
        required: true
        schema: { type: string }
    get:
      operationId: calendar.get_event
      summary: Read back a calendar event
      responses:
        '200':
          description: Calendar event
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/Event'
components:
  schemas:
    CreateEventInput:
      type: object
      additionalProperties: false
      required: [title, start, end]
      properties:
        title: { type: string, minLength: 1 }
        start: { type: string, format: date-time }
        end: { type: string, format: date-time }
    Event:
      type: object
      additionalProperties: false
      required: [id, title, start, end]
      properties:
        id: { type: string }
        title: { type: string }
        start: { type: string, format: date-time }
        end: { type: string, format: date-time }`;

function sourceIcon(type: CapabilitySource["sourceType"]) {
  if (type === "openapi") return <FileJson size={17} />;
  if (type === "har") return <Network size={17} />;
  return <Braces size={17} />;
}

function sourceTypeLabel(type: CapabilitySource["sourceType"]) {
  if (type === "openapi") return "OpenAPI";
  if (type === "har") return "HAR";
  return "Manual";
}

function PipelineStrip({ source, generation }: { source?: CapabilitySource; generation?: CapabilityGeneration | null }) {
  const sourceReady = Boolean(source);
  const sanitized = source?.status === "sanitized" || source?.status === "generated";
  const generated = source?.status === "generated" || generation?.status === "succeeded";
  const stages = [
    { label: "Source", caption: "Authorized input", done: sourceReady, icon: Import },
    { label: "Sanitize", caption: "Secrets removed", done: sanitized, icon: ScanSearch },
    { label: "Generate", caption: "Typed candidate", done: generated, icon: Sparkles },
    { label: "Validate", caption: "Contract + readback", done: generation?.package?.status === "validated" || generation?.package?.status === "published", icon: FlaskConical },
    { label: "Release", caption: "Private registry", done: generation?.package?.status === "published", icon: PackageCheck }
  ];

  return (
    <div className="pipeline-strip">
      {stages.map(({ label, caption, done, icon: Icon }, index) => (
        <div className={`pipeline-stage ${done ? "is-done" : ""}`} key={label}>
          <span className="pipeline-stage__icon">{done ? <Check size={16} /> : <Icon size={16} />}</span>
          <div>
            <strong>{label}</strong>
            <small>{caption}</small>
          </div>
          {index < stages.length - 1 ? <ChevronRight className="pipeline-stage__arrow" size={16} /> : null}
        </div>
      ))}
    </div>
  );
}

export function CapabilitiesPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const [tab, setTab] = useState<CapabilityTab>(searchParams.get("tab") === "registry" ? "registry" : "sources");
  const [sources, setSources] = useState<CapabilitySource[]>([]);
  const [registry, setRegistry] = useState<RegistryEntry[]>([]);
  const [selectedSourceId, setSelectedSourceId] = useState<string>();
  const [generation, setGeneration] = useState<CapabilityGeneration | null>(null);
  const [validation, setValidation] = useState<ValidationRun | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [showImport, setShowImport] = useState(false);
  const [form, setForm] = useState({
    name: "",
    sourceType: "openapi" as CapabilitySource["sourceType"],
    authorizationBasis: "Provider-published contract",
    rawContent: ""
  });

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    const [sourceResult, registryResult] = await Promise.allSettled([
      capabilityApi.listSources(),
      capabilityApi.listRegistry()
    ]);
    const nextSources = sourceResult.status === "fulfilled" ? sourceResult.value : [];
    setSources(nextSources);
    setRegistry(registryResult.status === "fulfilled" ? registryResult.value : []);
    setSelectedSourceId((current) => current ?? nextSources[0]?.id);

    if (sourceResult.status === "rejected" && registryResult.status === "rejected") {
      setError(describeApiError(sourceResult.reason));
    } else if (sourceResult.status === "rejected" || registryResult.status === "rejected") {
      setError("Part of the Capability Factory could not be refreshed. Available data is shown below.");
    }
    setLoading(false);
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const selectedSource = sources.find((source) => source.id === selectedSourceId);

  const resetFeedback = () => {
    setError(null);
    setNotice(null);
  };

  const changeTab = (next: CapabilityTab) => {
    setTab(next);
    setSearchParams(next === "registry" ? { tab: "registry" } : {}, { replace: true });
  };

  async function createSource(event: FormEvent) {
    event.preventDefault();
    resetFeedback();
    setBusy("create-source");
    try {
      const created = await capabilityApi.createSource(form);
      setSources((current) => [created, ...current]);
      setSelectedSourceId(created.id);
      setGeneration(null);
      setValidation(null);
      setShowImport(false);
      setForm({ name: "", sourceType: "openapi", authorizationBasis: "Provider-published contract", rawContent: "" });
      setNotice("Source imported. Sanitize it before generation.");
    } catch (nextError) {
      setError(describeApiError(nextError));
    } finally {
      setBusy(null);
    }
  }

  async function bootstrapDemo() {
    resetFeedback();
    setBusy("bootstrap");
    try {
      await capabilityApi.bootstrapDemo();
      await load();
      setShowImport(false);
      changeTab("registry");
      setNotice("Demo packs loaded: Calendar, Trip essentials, and GitHub discovery are active in the private registry.");
    } catch (nextError) {
      setError(describeApiError(nextError));
    } finally {
      setBusy(null);
    }
  }

  async function sanitize() {
    if (!selectedSource) return;
    resetFeedback();
    setBusy("sanitize");
    try {
      const updated = await capabilityApi.sanitizeSource(selectedSource.id);
      setSources((current) => current.map((source) => (source.id === updated.id ? updated : source)));
      setNotice("Sanitization complete. The generation context no longer contains raw secrets.");
    } catch (nextError) {
      setError(describeApiError(nextError));
    } finally {
      setBusy(null);
    }
  }

  async function generate() {
    if (!selectedSource) return;
    resetFeedback();
    setBusy("generate");
    try {
      let created = await capabilityApi.generateSource(selectedSource.id);
      setGeneration(created);
      if (created.status === "queued" || created.status === "running") {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 800));
        created = await capabilityApi.getGeneration(created.id);
        setGeneration(created);
      }
      setSources((current) =>
        current.map((source) => (source.id === selectedSource.id ? { ...source, status: "generated" } : source))
      );
      setNotice("Candidate built locally by the deterministic V1 builder. Review the semantic contract before validation.");
    } catch (nextError) {
      setError(describeApiError(nextError));
    } finally {
      setBusy(null);
    }
  }

  async function validatePackage(capabilityPackage: CapabilityPackage) {
    resetFeedback();
    setBusy("validate");
    try {
      let run = await capabilityApi.runValidation(capabilityPackage.id);
      setValidation(run);
      if (run.status === "running") {
        await new Promise<void>((resolve) => window.setTimeout(resolve, 800));
        run = await capabilityApi.getValidation(run.id);
        setValidation(run);
      }
      if (run.status === "passed") {
        setGeneration((current) => current && current.package ? {
          ...current,
          package: { ...current.package, status: "validated" }
        } : current);
        setNotice("Validation passed. The package is eligible for private publication.");
      }
    } catch (nextError) {
      setError(describeApiError(nextError));
    } finally {
      setBusy(null);
    }
  }

  async function publish(definition: CapabilityDefinition, capabilityPackage: CapabilityPackage) {
    resetFeedback();
    setBusy("publish");
    try {
      const definitions = generation?.definitions?.length ? generation.definitions : [definition];
      const packages = generation?.packages?.length ? generation.packages : [capabilityPackage];
      const attestations = new Map<string, string>();

      for (const item of packages) {
        const run = item.id === capabilityPackage.id && validation?.status === "passed"
          ? validation
          : await capabilityApi.runValidation(item.id);
        if (run.status !== "passed" || !run.attestationId) {
          throw new Error(`Validation did not produce an attestation for ${item.id}.`);
        }
        attestations.set(item.id, run.attestationId);
      }

      const publishedDefinitions = await Promise.all(
        definitions.map((item) => item.status === "published" ? item : capabilityApi.publishDefinition(item.id))
      );
      const publishedPackages = await Promise.all(
        packages.map((item) => item.status === "published" ? item : capabilityApi.publishPackage(item.id))
      );
      const definitionById = new Map(publishedDefinitions.map((item) => [item.id, item]));
      const orderedPackages = [...publishedPackages].sort((left, right) => {
        const leftRisk = definitionById.get(left.definitionId)?.risk;
        const rightRisk = definitionById.get(right.definitionId)?.risk;
        const leftWrite = leftRisk === "reversible_write" || leftRisk === "irreversible_write";
        const rightWrite = rightRisk === "reversible_write" || rightRisk === "irreversible_write";
        return Number(leftWrite) - Number(rightWrite);
      });
      for (const item of orderedPackages) {
        const itemDefinition = definitionById.get(item.definitionId);
        const attestationId = attestations.get(item.id);
        if (!itemDefinition || !attestationId) throw new Error(`Incomplete release dependency for ${item.id}.`);
        const release = await capabilityApi.createRelease({
          definitionId: itemDefinition.id,
          packageId: item.id,
          attestationId
        });
        await capabilityApi.activateRelease(release.id);
      }

      const publishedDefinition = publishedDefinitions.find((item) => item.id === definition.id) ?? definition;
      const publishedPackage = publishedPackages.find((item) => item.id === capabilityPackage.id) ?? capabilityPackage;
      setGeneration((current) => current ? {
        ...current,
        definition: publishedDefinition,
        candidate: publishedDefinition,
        package: publishedPackage,
        definitions: publishedDefinitions,
        packages: publishedPackages
      } : current);
      setNotice(`${publishedPackages.length} private capability release${publishedPackages.length === 1 ? "" : "s"} activated with readback dependencies.`);
      await load();
      changeTab("registry");
    } catch (nextError) {
      setError(describeApiError(nextError));
    } finally {
      setBusy(null);
    }
  }

  const candidateDefinition = generation?.definition ?? generation?.candidate;
  const candidatePackage = generation?.package;
  const candidateDefinitions = generation?.definitions?.length
    ? generation.definitions
    : candidateDefinition ? [candidateDefinition] : [];

  return (
    <div className="page-stack">
      <PageHeader
        eyebrow="Capabilities"
        title="Create capabilities from a platform contract."
        description="Add an OpenAPI contract and let Morph extract the actions your workflows and Agent can safely use."
        actions={
          <div className="button-row">
            {!loading && !sources.length ? (
              <Button variant="secondary" onClick={() => void bootstrapDemo()} loading={busy === "bootstrap"}>
                <PackageCheck size={16} /> Load demo
              </Button>
            ) : null}
            <Button variant="primary" onClick={() => setShowImport(true)}>
              <Plus size={16} /> Add source
            </Button>
          </div>
        }
      />

      <div className="subnav-row">
        <SegmentedControl
          value={tab}
          onChange={changeTab}
          ariaLabel="Capability Factory section"
          options={[
            { value: "sources", label: "Build", icon: <Sparkles size={15} /> },
            { value: "registry", label: "Available", icon: <PackageCheck size={15} /> }
          ]}
        />
      </div>

      {error ? <ErrorState message={error} onRetry={() => void load()} compact /> : null}
      {notice ? <SuccessNotice>{notice}</SuccessNotice> : null}

      {tab === "sources" ? (
        <>
          <PipelineStrip source={selectedSource} generation={generation} />
          <section className="factory-layout">
            <Panel padding={false} className="factory-list-panel">
              <div className="factory-list-panel__header">
                <div>
                  <span className="section-kicker">Sources</span>
                  <h2>Authorized inputs</h2>
                </div>
                <button type="button" className="icon-button icon-button--bordered" onClick={() => setShowImport(true)} aria-label="Import source">
                  <Plus size={17} />
                </button>
              </div>
              {loading ? (
                <LoadingState label="Loading sources…" />
              ) : sources.length ? (
                <div className="selection-list">
                  {sources.map((source) => (
                    <button
                      type="button"
                      key={source.id}
                      disabled={Boolean(busy)}
                      className={`selection-item ${source.id === selectedSourceId ? "is-selected" : ""}`}
                      onClick={() => {
                        resetFeedback();
                        setSelectedSourceId(source.id);
                        setGeneration(null);
                        setValidation(null);
                      }}
                    >
                      <span className="selection-item__icon">{sourceIcon(source.sourceType)}</span>
                      <span className="selection-item__main">
                        <strong>{source.name}</strong>
                        <small>{sourceTypeLabel(source.sourceType)} · {formatDate(source.createdAt)}</small>
                      </span>
                      <StatusPill status={source.status} />
                    </button>
                  ))}
                </div>
              ) : (
                <EmptyState
                  icon={<UploadCloud size={23} />}
                  title="No sources yet"
                  description="Start with an authorized OpenAPI contract. Additional source adapters are reserved for later versions."
                  action={<Button size="sm" onClick={() => setShowImport(true)}>Import source</Button>}
                />
              )}
            </Panel>

            <div className="factory-workbench">
              {!selectedSource ? (
                <Panel>
                  <EmptyState
                    icon={<FileSearch size={24} />}
                    title="Select a source"
                    description="Choose a source to inspect its authorization basis and move it through the production pipeline."
                  />
                </Panel>
              ) : (
                <>
                  <Panel>
                    <PanelHeader
                      title={selectedSource.name}
                      description={`${sourceTypeLabel(selectedSource.sourceType)} source`}
                      action={<StatusPill status={selectedSource.status} />}
                      icon={sourceIcon(selectedSource.sourceType)}
                    />
                    <div className="workbench-summary-grid">
                      <DefinitionList items={[
                        { label: "Authorization", value: selectedSource.authorizationBasis },
                        { label: "Imported", value: formatDate(selectedSource.createdAt) },
                        { label: "Source type", value: sourceTypeLabel(selectedSource.sourceType) }
                      ]} />
                      <div className="source-security-card">
                        <ShieldCheck size={20} />
                        <div>
                          <strong>Secrets removed before generation</strong>
                          <span>Only the sanitized contract is used to create capabilities. Credentials never enter a generated package.</span>
                        </div>
                      </div>
                    </div>
                    <details className="technical-details source-preview-details">
                      <summary>
                        <span>{selectedSource.status === "draft" ? "View raw contract" : "View sanitized contract"}</span>
                        <small>{selectedSource.status === "draft" ? "Not ready for generation" : "Secrets removed"}</small>
                      </summary>
                      <div className="source-preview">
                        <pre>{selectedSource.status === "draft"
                          ? selectedSource.rawContent || "No source content returned."
                          : selectedSource.sanitizedContent || selectedSource.rawContent || "No source content returned."}</pre>
                      </div>
                    </details>
                    <div className="button-row button-row--end">
                      {selectedSource.status === "draft" ? (
                        <Button onClick={() => void sanitize()} loading={busy === "sanitize"}>
                          <ScanSearch size={16} /> Remove secrets
                        </Button>
                      ) : null}
                      <Button
                        variant="primary"
                        onClick={() => void generate()}
                        loading={busy === "generate"}
                        disabled={selectedSource.status === "draft"}
                      >
                        <Sparkles size={16} /> {selectedSource.status === "generated" ? "Regenerate capabilities" : "Generate capabilities"}
                      </Button>
                    </div>
                  </Panel>

                  {generation ? (
                    <Panel className="candidate-panel">
                      <PanelHeader
                        title="Locally built candidate"
                        description="The deterministic V1 builder produced this definition and package; both remain independently versioned."
                        action={<StatusPill status={generation.status} />}
                        icon={<Fingerprint size={18} />}
                      />
                      {candidateDefinition && candidatePackage ? (
                        <>
                          <div className="capability-discovery-list">
                            <div className="capability-discovery-list__header">
                              <strong>{candidateDefinitions.length} action{candidateDefinitions.length === 1 ? "" : "s"} found</strong>
                              <span>Review risk and approval before publishing.</span>
                            </div>
                            {candidateDefinitions.map((definition) => (
                              <div key={definition.id}>
                                <span><Braces size={16} /></span>
                                <div><strong>{definition.name || definition.semanticId}</strong><small>{definition.semanticId}</small></div>
                                <StatusPill status={definition.risk} tone={definition.risk === "read" ? "info" : "warning"} />
                                <small>{titleCase(definition.approvalPolicy)} approval</small>
                              </div>
                            ))}
                          </div>

                          <details className="technical-details">
                            <summary><span>Technical package details</span><small>IDs, hashes, implementation, and retry policy</small></summary>
                            <div className="candidate-grid">
                              <div className="artifact-card">
                                <div className="artifact-card__header">
                                  <span><Braces size={17} /></span>
                                  <div><strong>Capability definition</strong><small>Semantic contract</small></div>
                                  <StatusPill status={candidateDefinition.status} />
                                </div>
                                <h3>{candidateDefinition.name || candidateDefinition.semanticId}</h3>
                                <DefinitionList items={[
                                  { label: "Semantic ID", value: <code>{candidateDefinition.semanticId}</code> },
                                  { label: "Approval", value: titleCase(candidateDefinition.approvalPolicy) },
                                  { label: "Contract hash", value: <code>{shortHash(candidateDefinition.contractHash)}</code> }
                                ]} />
                              </div>
                              <div className="artifact-card">
                                <div className="artifact-card__header">
                                  <span><PackageCheck size={17} /></span>
                                  <div><strong>Capability package</strong><small>Runtime implementation</small></div>
                                  <StatusPill status={candidatePackage.status} />
                                </div>
                                <h3>{candidatePackage.provider}</h3>
                                <DefinitionList items={[
                                  { label: "Implementation", value: <code>{candidatePackage.implementation.id}</code> },
                                  { label: "Retry class", value: titleCase(candidatePackage.implementation.retryClass) },
                                  { label: "Max attempts", value: candidatePackage.implementation.maxAttempts },
                                  { label: "Package digest", value: <code>{shortHash(candidatePackage.packageDigest)}</code> }
                                ]} />
                              </div>
                            </div>
                          </details>
                        </>
                      ) : (
                        <LoadingState label="Waiting for locally built artifacts…" />
                      )}

                      {validation ? (
                        <div className="validation-report">
                          <div className="validation-report__header">
                            <div>
                              <span className="section-kicker">Validation run</span>
                              <strong>{compactId(validation.id)}</strong>
                            </div>
                            <StatusPill status={validation.status} />
                          </div>
                          <div className="check-grid">
                            {validation.checks.map((check) => (
                              <div className={`check-item ${check.status === "passed" ? "is-passed" : "is-failed"}`} key={check.name}>
                                {check.status === "passed" ? <CheckCircle2 size={16} /> : <CircleDot size={16} />}
                                <div><strong>{check.name}</strong><small>{check.detail}</small></div>
                              </div>
                            ))}
                          </div>
                        </div>
                      ) : null}

                      {candidateDefinition && candidatePackage ? (
                        <div className="button-row button-row--end">
                          <Button onClick={() => void validatePackage(candidatePackage)} loading={busy === "validate"}>
                            <FlaskConical size={16} /> Run validation
                          </Button>
                          <Button
                            variant="primary"
                            onClick={() => void publish(candidateDefinition, candidatePackage)}
                            loading={busy === "publish"}
                            disabled={validation?.status !== "passed"}
                          >
                            <PackageCheck size={16} /> Publish private release
                          </Button>
                        </div>
                      ) : null}
                    </Panel>
                  ) : null}
                </>
              )}
            </div>
          </section>
        </>
      ) : (
        <section className="registry-layout">
          <Panel>
            <PanelHeader
              title="Available capabilities"
              description="These actions are available to workflows and your Agent."
              icon={<PackageCheck size={18} />}
              action={<StatusPill status={`${registry.length} entries`} tone="neutral" />}
            />
            {loading ? (
              <LoadingState label="Loading registry…" />
            ) : registry.length ? (
              <div className="registry-grid">
                {registry.map((entry) => (
                  <article className="registry-card" key={entry.release.id}>
                    <div className="registry-card__top">
                      <span className="registry-card__icon"><PackageCheck size={19} /></span>
                      <div>
                        <h3>{entry.definition.name || entry.definition.semanticId}</h3>
                        <code>{entry.definition.semanticId}@{entry.definition.version}</code>
                      </div>
                      <StatusPill status={entry.release.status} tone={entry.release.status === "active" ? "success" : "neutral"} />
                    </div>
                    {entry.definition.description.toLowerCase() !== (entry.definition.name || entry.definition.semanticId).toLowerCase()
                      ? <p>{entry.definition.description}</p>
                      : null}
                    <div className="registry-card__badges">
                      <span><Gauge size={13} /> {titleCase(entry.definition.risk)}</span>
                      <span><Network size={13} /> {entry.package.provider}</span>
                    </div>
                    <details className="technical-details registry-card__details">
                      <summary><span>Technical details</span></summary>
                      <DefinitionList items={[
                        { label: "Package", value: <code>{entry.package.id}@{entry.package.version}</code> },
                        { label: "Release", value: compactId(entry.release.id) },
                        { label: "Digest", value: <code>{shortHash(entry.package.packageDigest)}</code> },
                        { label: "Scope", value: titleCase(entry.release.scope) }
                      ]} />
                    </details>
                  </article>
                ))}
              </div>
            ) : (
              <EmptyState
                icon={<PackageCheck size={24} />}
                title="No active private releases"
                description="Complete validation and publish a locally built package to make it discoverable here."
                action={<Button size="sm" onClick={() => setTab("sources")}>Return to production pipeline</Button>}
              />
            )}
          </Panel>
        </section>
      )}

      {showImport ? (
        <div className="modal-shell" role="dialog" aria-modal="true" aria-labelledby="import-title">
          <button type="button" className="modal-shell__backdrop" onClick={() => setShowImport(false)} aria-label="Close dialog" />
          <form className="modal-card modal-card--wide" onSubmit={(event) => void createSource(event)}>
            <div className="modal-card__header">
              <div>
                <span className="eyebrow">New source</span>
                <h2 id="import-title">Import an authorized contract</h2>
                <p>Raw content is stored as a source artifact. Only the sanitized projection enters generation.</p>
              </div>
              <button type="button" className="icon-button" onClick={() => setShowImport(false)} aria-label="Close">
                <X size={19} />
              </button>
            </div>
            <div className="brief-boundaries">
              <span><PackageCheck size={15} /> Need prepared assets?</span>
              <button
                type="button"
                className="text-link text-link--button"
                onClick={() => void bootstrapDemo()}
                disabled={busy === "bootstrap"}
              >
                Load Trip + GitHub demo packs <ArrowRight size={13} />
              </button>
            </div>
            <div className="form-grid form-grid--two">
              <Field label="Source name" required>
                <input
                  value={form.name}
                  onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))}
                  placeholder="Calendar API v1"
                  required
                />
              </Field>
              <Field label="Source type" required>
                <input value="OpenAPI contract" readOnly aria-readonly="true" />
              </Field>
            </div>
            <Field label="Authorization basis" hint="Describe why this workspace may use and transform the source." required>
              <input
                value={form.authorizationBasis}
                onChange={(event) => setForm((current) => ({ ...current, authorizationBasis: event.target.value }))}
                required
              />
            </Field>
            <Field label="Source content" hint="Cookies, bearer tokens and personal data will be removed during sanitization." required>
              <textarea
                className="code-input"
                value={form.rawContent}
                onChange={(event) => setForm((current) => ({ ...current, rawContent: event.target.value }))}
                placeholder={form.sourceType === "openapi" ? openApiStarter : "Paste authorized source content…"}
                rows={12}
                required
              />
            </Field>
            {form.sourceType === "openapi" && !form.rawContent ? (
              <button type="button" className="text-link text-link--button" onClick={() => setForm((current) => ({
                ...current,
                name: current.name || "Calendar API v1",
                rawContent: openApiStarter
              }))}>
                Use the minimal Calendar starter <ArrowRight size={13} />
              </button>
            ) : null}
            <div className="modal-card__footer">
              <Button type="button" variant="ghost" onClick={() => setShowImport(false)}>Cancel</Button>
              <Button type="submit" variant="primary" loading={busy === "create-source"}>
                <Import size={16} /> Import source
              </Button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
}

# Morph Technical Architecture

> Software that assembles itself around you.

- Status: Draft
- Scope: Capability production platform, runtime orchestration, frontend interaction assembly, SDKs, verification, and governance
- Updated: 2026-07-20

## 1. Executive Summary

Morph turns a user's goal into a visible, editable, approvable, and verifiable workflow. It then renders that workflow as a task-specific interface and executes each step through explicit capabilities.

The architecture separates two planes:

1. **Production Plane**: discovers, imports, compiles, validates, reviews, versions, and publishes capabilities from official contracts, authorized source code, observed browser traffic, or recorded browser routines.
2. **Runtime Plane**: understands a goal, selects capabilities, compiles a workflow, generates a constrained UI specification, accepts user edits and approvals, executes with user-scoped grants, and verifies results by readback.

Morph should provide a frontend SDK, but the SDK is not a general-purpose API client and must not directly invoke provider APIs. It is a constrained client for the Morph Runtime. It can:

- describe the host application's UI surfaces and available components;
- submit goals, constraints, edits, and approval decisions;
- subscribe to workflow, execution, and verification events;
- render server-validated UI specifications;
- invoke only workflow actions that the Runtime has exposed for the current workflow version;
- request provider connections or browser handoff through explicit runtime flows.

Provider credentials, capability implementation selection, policy checks, approval enforcement, and external side effects remain server-side.

## 2. Goals and Non-Goals

### 2.1 Goals

- Support both pre-integrated platforms and ad hoc, previously unknown platforms.
- Represent all executable actions as versioned semantic capabilities with schemas, provenance, risk, authorization, and verification metadata.
- Compile model output into a deterministic, inspectable workflow rather than execute free-form plans.
- Generate task-specific interfaces from a constrained UI schema and a trusted component registry.
- Keep frontend state, workflow state, approval state, and execution state synchronized.
- Execute every external action under the current user's explicit grant.
- Require preview and approval for consequential effects.
- Verify business outcomes through readback or another declared evidence strategy.
- Provide a promotion path from one-time browser actions to reusable private or registry capabilities.
- Make production, validation, rollout, revocation, and deprecation first-class platform functions.

### 2.2 Non-Goals

- Arbitrary generated JavaScript execution in the browser.
- Direct provider credential access from generated UI, the model, or capability definitions.
- Automatically publishing captured private APIs as shared capabilities.
- Treating an HTTP success response as sufficient evidence of business completion.
- Bypassing authentication, access control, anti-automation mechanisms, paywalls, or provider terms.
- Guaranteeing that every website can be converted into a stable API integration.

## 3. Core Concepts

### 3.1 Capability

A Capability is a semantic action contract, not a URL or a function pointer.

```yaml
id: calendar.create_event
version: 1.2.0
provider: google-calendar
resource: event
action: create
description: Create an event in the connected calendar

input_schema:
  $ref: morph://schemas/calendar/create-event-input@1
output_schema:
  $ref: morph://schemas/calendar/event@1

risk:
  class: reversible_write
  approval: preview_and_confirm

auth:
  connection_type: oauth2
  required_scopes:
    - calendar.events.write

implementations:
  - id: google-calendar-api-v3
    kind: official_api
    priority: 100
  - id: google-calendar-browser-v1
    kind: browser_routine
    priority: 10

verification:
  strategy: read_after_write
  capability: calendar.get_event
  assertion: output.event_id == readback.event_id

provenance:
  source_type: openapi
  source_ref: google-calendar-v3
  confidence: verified
```

### 3.2 Capability Implementation

A semantic capability can have multiple implementations. Implementations are runtime adapters with their own health, compatibility, policy, and validation evidence.

Implementation kinds:

- `official_api`
- `derived_api`
- `observed_api`
- `browser_routine`
- `local_transform`
- `human_handoff`

Workflow nodes reference the semantic capability. The Runtime selects a compatible implementation according to trust, policy, user connection, region, availability, and health.

### 3.3 Workflow

A Workflow is a versioned execution contract containing:

- normalized goal and constraints;
- typed nodes and data dependencies;
- capability and implementation constraints;
- input bindings and editable parameters;
- risk and approval requirements;
- success, failure, retry, compensation, and verification behavior;
- UI projection metadata;
- an immutable version hash.

Only an approved workflow version may execute write effects. Any material edit produces a new version and invalidates approvals affected by that edit.

### 3.4 Morph Site

A Morph Site is a runtime projection of a workflow into a constrained UI specification. It is not an independently generated application and does not contain provider credentials or arbitrary executable code.

### 3.5 Grant and Connection

- **Connection**: the user's revocable relationship with a provider or controlled browser session.
- **Grant**: the scoped authorization available to one runtime operation or workflow.
- **Approval**: the user's consent to a specific side-effect preview on a specific workflow version.

These are separate objects. A user may be connected to a provider but still need to approve a particular write.

### 3.6 Evidence and Receipt

Evidence is a structured observation used to establish outcome state. A Receipt binds together:

- workflow version;
- capability and implementation versions;
- approval record;
- redacted invocation result;
- readback evidence;
- verification outcome;
- timestamps and trace identifiers.

## 4. System Context

```mermaid
flowchart LR
    User["User"] --> Shell["Morph Shell + Frontend SDK"]
    Shell <--> Gateway["Runtime Gateway"]

    Gateway --> Planner["Intent and Workflow Compiler"]
    Planner --> Registry["Capability Registry"]
    Planner --> UIP["UI Composer"]
    Gateway --> Orchestrator["Workflow Orchestrator"]
    Orchestrator --> Policy["Policy and Approval Engine"]
    Orchestrator --> Executor["Capability Runtime"]
    Broker["Credential Broker"] --> Executor
    Executor --> Providers["APIs and Connected Services"]
    Executor --> Browser["Controlled Browser Runtime"]
    Providers --> Verifier["Readback Verifier"]
    Browser --> Verifier
    Verifier --> Receipt["Evidence and Receipt Store"]
    Orchestrator --> Gateway

    Sources["OpenAPI / Source / HAR / Browser Recording"] --> Compiler["Capability Production Platform"]
    Compiler --> Validation["Validation and Review"]
    Validation --> Registry
```

## 5. Plane Separation

### 5.1 Production Plane

The Production Plane answers: _What actions can Morph safely and reliably perform?_

It owns:

- source ingestion and authorization records;
- sanitization and secret detection;
- resource/action inference;
- schema generation and compatibility analysis;
- risk, auth, and policy classification;
- implementation packaging;
- static, contract, sandbox, and replay tests;
- human review queues;
- provenance, evidence, confidence, and promotion state;
- versioning, rollout, health, deprecation, and revocation.

### 5.2 Runtime Plane

The Runtime Plane answers: _What should Morph do for this user, now, and how can it prove the result?_

It owns:

- goal and constraint normalization;
- capability retrieval and matching;
- workflow compilation and validation;
- UI specification composition;
- user edits, previews, and approvals;
- grant resolution;
- implementation selection;
- typed execution and event streaming;
- retries, fallbacks, compensation, and handoff;
- readback verification and receipts.

### 5.3 Control Plane

The Control Plane governs both production and runtime:

- tenants, users, roles, environments, and feature flags;
- provider configuration and connection policies;
- capability allowlists and deny rules;
- risk policies and approval thresholds;
- quotas, rate limits, budgets, and concurrency;
- audit logs, observability, incident controls, and emergency revocation.

## 6. Capability Production Platform

### 6.1 Source Types

| Source | Input | Typical trust | Default publication scope |
| --- | --- | --- | --- |
| Declared | OpenAPI, MCP schema, SDK types, official plugin | High | Registry candidate |
| Derived | Authorized source code, routes, types, tests | Medium-high | Private/workspace candidate |
| Observed | User-authorized HAR or controlled network capture | Medium-low | Session/private candidate |
| Recorded | Browser DOM/computer-use routine | Low | Session/private implementation |

### 6.2 Production Pipeline

```mermaid
flowchart LR
    I["Ingest"] --> S["Sanitize"]
    S --> D["Detect resources and actions"]
    D --> T["Infer semantic contract"]
    T --> R["Classify risk and auth"]
    R --> P["Package implementation"]
    P --> V["Validate"]
    V --> H["Human review"]
    H --> B["Version and publish"]
    B --> M["Monitor and promote"]
```

#### Ingest

- Store the source type, owner, authorization basis, environment, and capture time.
- Compute a content hash and retain a redacted immutable source artifact when policy permits.
- Reject sources without a declared ownership or authorization basis.

#### Sanitize

- Remove cookies, authorization headers, secrets, tokens, personal data, and unrelated payload fields.
- Classify retained fields as stable input, session-derived input, secret reference, environmental value, or unknown.
- Run secret scanners before any artifact reaches a model context or shared store.

#### Semantic compilation

- Extract resource, action, intent, input/output schemas, errors, pagination, idempotency, and expected side effects.
- Generate stable semantic IDs independent of URLs and implementation details.
- Mark every inferred field with confidence and source evidence.

#### Risk and auth classification

- Determine data sensitivity, write reversibility, financial or communication effects, required scopes, and verification needs.
- Risk classification is policy-validated; model classification alone is never authoritative.

#### Packaging

- Compile the source into an adapter package with a typed invocation interface.
- Separate static adapter code from runtime secret injection.
- Declare supported regions, account types, rate limits, and implementation prerequisites.

### 6.3 Validation Stages

| Stage | Purpose | Required for |
| --- | --- | --- |
| Schema lint | Valid JSON Schema and metadata | All candidates |
| Static security scan | Secrets, unsafe code, unexpected network targets | All candidates |
| Contract tests | Fixtures conform to input/output/error schemas | All reusable candidates |
| Safe replay | Confirm stable request shape in an authorized sandbox | API implementations |
| Browser replay | Confirm selectors, waits, and result extraction | Browser routines |
| Write-effect test | Validate preview, idempotency, and cleanup | Write capabilities |
| Readback test | Establish business result evidence | Published write capabilities |
| Human review | Review low-confidence semantics, auth, and risk | Observed/derived writes |
| Canary execution | Controlled rollout with monitoring | Shared registry publication |

### 6.4 Capability Lifecycle

```text
Draft
  -> Sanitized
  -> Candidate
  -> Validated
  -> Private Published
  -> Canary
  -> Registry Published
  -> Deprecated
  -> Revoked
```

Observed and Recorded sources never skip directly from capture to shared publication.

### 6.5 Ad Hoc Capability Promotion

Unknown platforms use a progressive lifecycle:

```text
Ad hoc browser action
  -> Session Capability
  -> Private Candidate
  -> Verified Private Capability
  -> Reviewed Registry Capability
```

- A `Session Capability` is scoped to one task and browser session.
- A `Private Capability` may be reused by one user or workspace.
- A `Registry Capability` requires stable contracts, policy approval, validation evidence, and operational ownership.

### 6.6 Production Platform Functions

The production console should provide:

- source import and capture-session management;
- a sanitized traffic/source inspector;
- capability schema and semantic editor;
- risk and authorization review;
- test fixture and environment management;
- replay runner and result diffing;
- implementation priority and fallback configuration;
- version comparison and compatibility checks;
- publication, canary, rollback, deprecation, and revocation;
- health, success rate, latency, schema drift, and verification dashboards;
- ownership and incident contact metadata.

## 7. Runtime Architecture

### 7.1 Request Lifecycle

```mermaid
sequenceDiagram
    participant U as User
    participant F as Morph Frontend SDK
    participant G as Runtime Gateway
    participant P as Planner / Workflow Compiler
    participant R as Capability Registry
    participant O as Orchestrator
    participant E as Capability Runtime
    participant V as Verifier

    U->>F: Express goal and constraints
    F->>G: Create task
    G->>P: Normalize intent and success conditions
    P->>R: Retrieve eligible capabilities
    R-->>P: Contracts, risk, auth, health
    P-->>G: Typed workflow draft + UI spec
    G-->>F: Workflow version and render model
    U->>F: Edit parameters and choices
    F->>G: Submit workflow patch
    G->>P: Revalidate and create new version
    P-->>F: Updated workflow and effect preview
    U->>F: Approve effect preview
    F->>G: Signed approval intent
    G->>O: Execute approved workflow version
    O->>E: Invoke validated capability inputs
    E-->>O: Redacted invocation result
    O->>V: Run declared verification
    V-->>O: Evidence and outcome
    O-->>F: Verified receipt and final state
```

### 7.2 Intent Planner

The planner produces a draft, not executable authority. It may:

- normalize the goal and constraints;
- extract success conditions;
- retrieve candidate capabilities;
- propose node ordering and data bindings;
- explain why each action is needed;
- propose UI projection and decision points.

It may not:

- invent capabilities not returned by the Registry;
- weaken risk or approval policy;
- access raw credentials;
- issue external effects;
- declare completion without verification evidence.

### 7.3 Workflow Compiler

The compiler validates and normalizes planner output:

- every node references an eligible capability version range;
- all inputs are typed and their sources are traceable;
- data dependencies form a valid DAG or explicitly modeled loop;
- risk and approval metadata comes from policy and registry data;
- write nodes define preview and verification behavior;
- failure and fallback edges are valid;
- secrets are represented only as broker references;
- UI-editable fields are explicitly declared;
- execution receives an immutable workflow hash.

### 7.4 Workflow State Model

```text
Draft
  -> WaitingForInput
  -> ReadsRunning
  -> ReadyForReview
  -> WaitingForConnection
  -> WaitingForApproval
  -> Approved
  -> Executing
  -> Verifying
  -> Verified | PartiallyVerified | Failed | Cancelled | NeedsHandoff
```

Node state and workflow state are separate. A workflow can be partially verified even when individual nodes succeeded.

### 7.5 Orchestrator

The orchestrator is deterministic once a workflow version is approved. It owns:

- dependency scheduling and concurrency;
- node input materialization;
- policy and approval checks immediately before effect;
- timeouts, bounded retries, and circuit breakers;
- idempotency keys and duplicate suppression;
- implementation fallback rules;
- compensation for declared reversible writes;
- cancellation and user handoff;
- event emission and durable checkpoints.

### 7.6 Capability Runtime

Each invocation follows the same envelope:

```json
{
  "invocation_id": "inv_123",
  "workflow_id": "wf_123",
  "workflow_version": 4,
  "node_id": "create-calendar-events",
  "capability": "calendar.create_events@^1.0.0",
  "implementation_policy": {
    "allowed_kinds": ["official_api", "browser_routine"]
  },
  "input": {},
  "connection_ref": "conn_opaque",
  "approval_ref": "approval_opaque",
  "idempotency_key": "opaque",
  "trace_context": {}
}
```

The Runtime:

1. resolves a compatible implementation;
2. validates inputs again at the trust boundary;
3. verifies connection scopes and approval binding;
4. obtains short-lived credentials from the Broker;
5. invokes the adapter or browser runtime;
6. validates and redacts output;
7. emits evidence for verification;
8. destroys ephemeral credential material.

## 8. Frontend Runtime and SDK

### 8.1 Why an SDK Is Needed

A frontend SDK is useful because Morph interfaces are dynamic but must obey stable runtime semantics. Without an SDK, every host application would separately implement:

- workflow and node state synchronization;
- streaming events and reconnection;
- schema-based form generation;
- workflow patch semantics;
- approval previews and version binding;
- connection and browser handoff flows;
- rendering policy and component allowlists;
- telemetry, accessibility, and error handling.

The SDK provides one controlled protocol between generated interaction and the Runtime.

### 8.2 Security Boundary

The SDK does **not** provide `capability.call(id, input)` for arbitrary direct execution.

Instead, it exposes workflow-scoped commands such as:

```ts
const morph = createMorphClient({
  runtimeUrl,
  sessionToken,
  surfaces: ["main", "drawer", "modal"],
  components: componentManifest,
});

const task = await morph.tasks.create({
  goal: "Plan a two-day trip to Seattle",
  constraints: { budget: 600 },
});

task.subscribe((event) => render(event.renderModel));

await task.patchWorkflow({
  baseVersion: 3,
  operations: [
    { op: "replace", path: "/nodes/places/input/neighborhood", value: "Ballard" },
  ],
});

await task.approve({
  workflowVersion: 4,
  previewId: "preview_123",
});
```

For a user action already exposed by the current render model:

```ts
await task.dispatch({
  actionId: "action_replace_place_123",
  payload: { candidateId: "place_456" },
  renderRevision: 12,
});
```

`actionId` is opaque, workflow-scoped, short-lived, and server-authorized. It maps to a validated workflow patch or command, not to an arbitrary provider endpoint.

### 8.3 SDK Packages

Suggested package boundaries:

| Package | Responsibility |
| --- | --- |
| `@morph/client` | Runtime API, sessions, tasks, commands, event stream |
| `@morph/react` | React providers, hooks, error boundaries, renderer bindings |
| `@morph/ui-schema` | UI specification types and validators |
| `@morph/components` | Trusted default component library |
| `@morph/host-sdk` | Host surface registration, navigation, modals, theming |
| `@morph/capture-sdk` | Explicit browser capture-session UI and sanitized export |
| `@morph/adapter-sdk` | Server-side capability adapter authoring and test harness |

`@morph/adapter-sdk` is server-side and must not be bundled into generated frontend applications.

### 8.4 UI Specification

The UI Composer emits a constrained render model:

```json
{
  "schemaVersion": "1.0",
  "workflowId": "wf_123",
  "workflowVersion": 4,
  "renderRevision": 12,
  "layout": {
    "type": "stack",
    "children": [
      { "type": "goal-summary", "bind": "/goal" },
      { "type": "workflow-stepper", "bind": "/nodes" },
      { "type": "trip-timeline", "bind": "/outputs/itinerary" },
      { "type": "budget-summary", "bind": "/outputs/budget" },
      { "type": "approval-card", "bind": "/pendingApproval" }
    ]
  },
  "actions": {
    "replacePlace": {
      "actionId": "action_replace_place_123",
      "inputSchema": {
        "type": "object",
        "required": ["candidateId"]
      }
    }
  }
}
```

The renderer must reject:

- unknown component types;
- inline scripts or event handler source;
- remote component URLs not in the host manifest;
- bindings outside the permitted render data tree;
- actions not present in the current action map;
- stale render revisions for consequential edits.

### 8.5 Component Registry

Each trusted component declares:

- component ID and version;
- accepted props schema;
- readable data bindings;
- emitted semantic events;
- supported host surfaces and dimensions;
- accessibility contract;
- data sensitivity restrictions;
- loading, empty, error, and partial states.

The model chooses from component descriptions; it does not author the component implementation.

### 8.6 Client/Server State Ownership

| State | Authority |
| --- | --- |
| Goal text being typed | Client |
| Workflow definition and version | Server |
| Node execution state | Server |
| Local unsaved form draft | Client |
| Submitted workflow patch | Server after validation |
| Approval preview | Server |
| Approval decision | Server record bound to user and version |
| Provider connection status | Credential Broker / server |
| Render model | Server, rendered by client |
| UI navigation and transient open/closed state | Client |
| Verification status and receipt | Server |

The client may optimistically render low-risk local changes, but it cannot mark a workflow approved, executed, or verified.

### 8.7 Event Protocol

Use Server-Sent Events or WebSocket transport behind a transport-neutral SDK protocol. Events should be resumable with a monotonically increasing cursor.

Core events:

```text
task.created
workflow.drafted
workflow.version_created
render.updated
node.started
node.progress
node.waiting_for_input
connection.required
approval.required
approval.recorded
node.succeeded
node.failed
implementation.fallback_requested
verification.started
verification.completed
receipt.created
task.needs_handoff
task.completed
```

Every event includes `task_id`, `workflow_version`, `event_id`, `timestamp`, and redacted trace context.

### 8.8 Approval UX Contract

An approval request must include:

- exact workflow version and affected node IDs;
- provider and account identity in user-readable form;
- effect summary and structured diff;
- quantity, recipients, time range, and cost where applicable;
- reversibility and compensation information;
- verification strategy;
- expiration time.

Approvals are invalidated if relevant inputs, implementation risk, target account, effect quantity, recipient, or cost changes.

## 9. Ad Hoc Platform Runtime

### 9.1 Decision Strategy

When no eligible registered capability exists:

```text
Can an official or authorized contract be imported quickly?
  yes -> compile private candidate
  no
    Can the task be completed in a controlled browser session?
      no -> human handoff
      yes
        Observe a user-authorized operation if needed
        -> create Session Capability
        -> execute via browser or safe observed request
        -> verify through page/API readback
        -> optionally propose private promotion
```

### 9.2 Controlled Browser Runtime

The browser runtime should provide:

- isolated per-user sessions;
- domain and action allowlists derived from the workflow;
- explicit capture indicators and stop controls;
- secret and personal-data redaction;
- structured DOM/accessibility-tree observations;
- bounded network observation for the authorized domain and time window;
- screenshot and extracted-data evidence;
- user takeover for CAPTCHA, login, consent, and ambiguous decisions;
- no persistence of raw cookies outside the session store.

### 9.3 Observed Request Classification

Captured fields are classified as:

- semantic input;
- stable provider constant;
- derived session field;
- authentication material;
- anti-CSRF material;
- telemetry/noise;
- personal or sensitive data;
- unknown.

Only semantic inputs and necessary non-secret stable constants enter a candidate contract. Runtime-specific fields are resolved at invocation time from the current authorized session.

### 9.4 Safe Replay Rules

- Read requests may be replayed only against the authorized provider/account and within rate limits.
- Write requests require a declared test target or an explicit effect preview and approval.
- Payment, destructive, messaging, publishing, cancellation, or legal-consent effects are not automatically replayed during discovery.
- A replay must use an idempotency strategy where available.
- Failed stability tests fall back to the browser routine rather than repeatedly probing the internal endpoint.

## 10. Verification Architecture

### 10.1 Verification Strategies

| Strategy | Example | Strength |
| --- | --- | --- |
| Read after write | Create event, then fetch event by ID | Strong |
| Query by correlation | Search for created item using deterministic marker | Strong-medium |
| State diff | Compare before/after resource state | Strong-medium |
| Independent source | Confirm message appears in sent folder | Medium |
| Browser evidence | Page state and extracted result after action | Medium-low |
| Provider acknowledgement only | API accepted request | Weak |
| User confirmation | User confirms external outcome | Context-dependent |

Every write capability declares its minimum acceptable verification strength.

### 10.2 Outcome Semantics

- `Verified`: declared success assertions passed with sufficient evidence.
- `PartiallyVerified`: effect likely occurred but some assertions or items are unresolved.
- `Unverified`: invocation returned but no sufficient evidence exists.
- `Failed`: declared success conditions failed or the effect was rejected.
- `Unknown`: runtime lost observability after a potentially effective operation; automatic retry is prohibited unless idempotency is proven.

### 10.3 Receipt Schema

```json
{
  "receiptId": "rcpt_123",
  "workflow": { "id": "wf_123", "version": 4, "hash": "sha256:..." },
  "approval": { "id": "appr_123", "previewHash": "sha256:..." },
  "capability": { "id": "calendar.create_events", "version": "1.2.0" },
  "implementation": { "id": "google-calendar-api-v3", "version": "3.4.1" },
  "invocation": { "id": "inv_123", "status": "succeeded" },
  "verification": {
    "strategy": "read_after_write",
    "status": "verified",
    "assertions": []
  },
  "evidenceRefs": ["evidence_123"],
  "createdAt": "2026-07-20T00:00:00Z"
}
```

## 11. Identity, Authorization, and Security

### 11.1 Credential Flow

```text
User connects provider
  -> Credential Broker stores encrypted revocable connection
  -> Workflow references provider + opaque connection ID + scopes
  -> Runtime requests just-in-time short-lived access
  -> Adapter receives access only for the invocation
  -> Logs and outputs are redacted
  -> Ephemeral credential material is destroyed
```

### 11.2 Trust Boundaries

1. **Generated plan boundary**: model output is untrusted and schema-validated.
2. **Frontend boundary**: client commands are untrusted and reauthorized server-side.
3. **Adapter boundary**: implementation packages have declared network and secret access.
4. **Provider boundary**: responses are untrusted and schema-validated.
5. **Capture boundary**: browser traffic may contain secrets and is sanitized before reuse.
6. **Evidence boundary**: receipts are redacted and integrity-protected.

### 11.3 Required Controls

- tenant and user isolation;
- encrypted credential storage and key rotation;
- least-privilege scopes;
- network egress allowlists per implementation;
- content security policy and no arbitrary generated scripts;
- schema validation at every service boundary;
- approval binding to user, workflow hash, target, and preview hash;
- idempotency and replay protection;
- immutable audit events with redacted payloads;
- capability and implementation emergency kill switches;
- data retention and deletion policies by artifact type.

## 12. Data Model

Primary entities:

| Entity | Key relationships |
| --- | --- |
| `CapabilityDefinition` | Has versions and implementations |
| `CapabilityImplementation` | Belongs to definition; has validation runs and health |
| `CapabilitySource` | Owns provenance artifact and authorization basis |
| `ValidationRun` | Tests a specific implementation version in an environment |
| `Publication` | Binds version to scope, rollout, and policy state |
| `Connection` | Belongs to user/tenant and provider |
| `Task` | Owns goals, workflows, and current render revision |
| `WorkflowVersion` | Immutable DAG and policy annotations |
| `WorkflowNodeRun` | Execution attempt for a node/version |
| `ApprovalRequest` | Effect preview for a workflow version |
| `ApprovalRecord` | User decision bound to preview hash |
| `Invocation` | One adapter execution attempt |
| `Evidence` | Redacted verification observation |
| `Receipt` | Integrity-bound final outcome record |
| `CaptureSession` | Time/domain-scoped authorized browser observation |

## 13. Service Boundaries

The first implementation can be a modular monolith, while preserving these logical boundaries:

| Module/service | API responsibility |
| --- | --- |
| Runtime Gateway | User/session auth, task API, event stream |
| Planner | Intent normalization and capability-constrained proposal |
| Workflow Compiler | Deterministic workflow and patch validation |
| UI Composer | Constrained render model generation |
| Registry | Capability search, contracts, versions, health |
| Production Platform | Ingestion, compilation, validation, publication |
| Policy Engine | Risk, eligibility, approval, tenant policy |
| Orchestrator | Durable execution and node scheduling |
| Capability Runtime | Adapter isolation and invocation envelope |
| Credential Broker | Connections, scopes, short-lived access |
| Browser Runtime | Controlled browser execution and capture |
| Verifier | Evidence collection and success assertions |
| Receipt Store | Audit-safe execution outcomes |

Do not split these into separate deployable services before scale or security isolation requires it. The module boundaries and durable data contracts matter more than early microservices.

## 14. Reliability and Observability

### 14.1 Reliability Rules

- Every node declares timeout, retry class, idempotency, and failure behavior.
- Unknown write outcome is never blindly retried.
- Implementation fallback that changes execution method requires policy evaluation and may require renewed user approval.
- Workflow progress is durably checkpointed.
- Event delivery is at-least-once; clients deduplicate by event ID.
- Long-running tasks survive client disconnects.
- Browser routines have bounded step counts and takeover timeouts.

### 14.2 Metrics

Track by capability and implementation version:

- selection and invocation count;
- input validation failures;
- execution success and latency;
- verification success and strength;
- unknown-outcome rate;
- approval abandonment;
- fallback and takeover rate;
- schema drift;
- credential/scope failures;
- browser selector and extraction failures;
- user edits following planner proposals.

### 14.3 Tracing

One trace should connect:

```text
task -> workflow version -> node run -> approval -> invocation
     -> provider/browser operation -> verification -> receipt
```

Payloads must be redacted before log or telemetry export.

## 15. API Surface

### 15.1 Runtime API

```text
POST   /v1/tasks
GET    /v1/tasks/{taskId}
GET    /v1/tasks/{taskId}/events
POST   /v1/tasks/{taskId}/workflow/patch
POST   /v1/tasks/{taskId}/actions/{actionId}
POST   /v1/tasks/{taskId}/approvals/{approvalId}/decide
POST   /v1/tasks/{taskId}/connections/{provider}/begin
POST   /v1/tasks/{taskId}/execute
POST   /v1/tasks/{taskId}/cancel
GET    /v1/tasks/{taskId}/receipts
```

### 15.2 Production API

```text
POST   /v1/capability-sources
POST   /v1/capability-sources/{sourceId}/compile
GET    /v1/capability-candidates/{candidateId}
PATCH  /v1/capability-candidates/{candidateId}
POST   /v1/capability-candidates/{candidateId}/validate
POST   /v1/capability-candidates/{candidateId}/review
POST   /v1/capability-candidates/{candidateId}/publish
POST   /v1/capabilities/{capabilityId}/deprecate
POST   /v1/implementations/{implementationId}/revoke
GET    /v1/implementations/{implementationId}/health
```

### 15.3 Capture API

```text
POST   /v1/capture-sessions
POST   /v1/capture-sessions/{sessionId}/stop
GET    /v1/capture-sessions/{sessionId}/sanitized-artifact
POST   /v1/capture-sessions/{sessionId}/propose-capability
DELETE /v1/capture-sessions/{sessionId}/raw-artifact
```

## 16. Testing Strategy

### 16.1 Production Plane

- golden OpenAPI/source/HAR fixtures;
- secret-redaction adversarial tests;
- semantic contract snapshot tests;
- schema compatibility tests;
- policy classification cases;
- adapter contract and network allowlist tests;
- browser replay fixtures;
- promotion and revocation tests.

### 16.2 Runtime Plane

- planner output fuzzing against workflow schemas;
- invalid capability and prompt-injection rejection;
- workflow patch/version conflict tests;
- approval invalidation tests;
- idempotency and unknown-write-outcome tests;
- fallback requiring renewed approval;
- event reconnection and deduplication;
- readback and partial-verification cases;
- credential isolation and redaction tests.

### 16.3 Frontend SDK

- render-schema conformance;
- unknown component/action rejection;
- stale revision and workflow version handling;
- accessibility and keyboard navigation;
- offline/reconnect behavior;
- malicious binding and payload tests;
- approval UI snapshot and structured-diff tests.

## 17. Deployment Topology

### 17.1 MVP

- Web application containing Morph Shell and trusted component renderer.
- Modular backend containing Gateway, Planner, Workflow Compiler, Registry, Orchestrator, Policy, Verifier, and Receipt Store.
- Isolated worker process for capability adapters.
- Optional isolated controlled-browser worker.
- Relational database for definitions and runtime state.
- Object storage for redacted artifacts and evidence.
- Queue/durable job system for execution.
- External secret manager or encrypted credential store.

### 17.2 Later Isolation

Split services when required by:

- credential boundary isolation;
- untrusted or third-party adapter execution;
- browser workload scaling;
- regional data residency;
- independent production-plane release cadence;
- high-volume durable workflow execution.

## 18. Recommended MVP Slice

The MVP should implement the architectural contract without implementing every source or risk class.

### Production Plane

- Import one declared OpenAPI source.
- Import one sanitized HAR fixture as an Observed candidate.
- Display schema, provenance, confidence, risk, and validation results.
- Support Candidate -> Validated -> Private Published lifecycle.

### Runtime Plane

- One travel-planning goal.
- Two read capabilities and one reversible calendar write.
- Versioned workflow, editable parameters, and constrained UI spec.
- Approval preview bound to workflow version.
- Calendar write followed by readback verification.
- Verified receipt.

### Frontend SDK

- `tasks.create`, `subscribe`, `patchWorkflow`, `dispatch`, and `approve`.
- React renderer for goal summary, stepper, form, comparison, timeline, budget, approval, and receipt.
- SSE reconnection and revision handling.
- No arbitrary `capability.call` API.

## 19. Key Architectural Decisions

| Decision | Rationale |
| --- | --- |
| Add a frontend SDK | Dynamic UI requires one safe state, action, approval, and event protocol |
| SDK calls Runtime, not providers | Keeps credentials, policy, and side-effect enforcement server-side |
| Workflow-scoped opaque actions | Prevents generated UI from invoking arbitrary capabilities |
| Schema-driven UI | Allows adaptive interaction without arbitrary code execution |
| Semantic capability separate from implementation | Enables API/browser fallback without rewriting workflows |
| Production and Runtime planes are separate | Capability trust must be established before user execution |
| Session Capability for ad hoc platforms | Supports unknown sites without pretending every capture is reusable |
| Progressive capability promotion | Prevents captured internal APIs from becoming shared automatically |
| Approval bound to version and preview | Prevents post-approval mutation of effects |
| Readback defines completion | Provider acknowledgement alone is insufficient |
| Start as modular monolith | Preserves boundaries while minimizing early distributed-system cost |

## 20. Open Questions

- Which host environments must the first frontend SDK support: standalone web only, embedded SaaS, or browser extension?
- Is UI composition performed entirely server-side, or can the client make non-semantic layout adaptations?
- What is the minimum evidence strength required for each risk class?
- Can private Observed capabilities persist beyond the browser session, and under which provider policies?
- Which adapter isolation model is required: process, container, WASM, or trusted in-process adapters?
- How are capability ownership and operational responsibility assigned after registry publication?
- Which edits invalidate only downstream nodes, and which require full workflow recompilation?
- How should cost, rate-limit, and latency budgets influence implementation selection?

## 21. Next Design Documents

This architecture should be followed by narrower specifications:

1. Capability Schema and Versioning Specification.
2. Workflow DAG, Patch, and State Machine Specification.
3. Morph UI Schema and Component Contract.
4. Frontend SDK API and Event Protocol.
5. Capability Adapter SDK and Isolation Model.
6. Browser Capture, Sanitization, and Session Capability Specification.
7. Approval, Policy, and Receipt Specification.
8. Credential Broker Threat Model.
9. Production Validation and Publication Runbook.

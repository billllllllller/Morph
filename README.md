# Morph

> Software that assembles around your goal—and proves what it did.

**Hackathon category:** Apps for Your Life

AI agents are powerful, but their behavior is often opaque and unpredictable. Morph moves the durable part of an agentic experience into explicit artifacts:

- platform operations become typed, versioned **Capabilities**;
- a user goal becomes a visible **Workflow** and a purpose-built **Experience**;
- every consequential action is previewed and approved by the user;
- every claimed result is checked before Morph issues a **Receipt**.

The core idea is simple: use a Coding Agent where flexibility is valuable—creating capabilities, workflows, and interfaces—then turn the accepted result into a deterministic, inspectable runtime contract.

This repository is the complete Hackathon V1 vertical slice. It contains the Capability Factory, Workflow and Experience generation, consumer runtime, trusted approval host, verifier, frontend SDK, external Agent Gateway, and two end-to-end demos. It intentionally does not implement another model, planner, prompt loop, or Agent memory system.

## Built with Codex and GPT-5.6

Morph V1 was developed with Codex during OpenAI Build Week. Codex helped turn the product thesis into typed Capability, Workflow, Experience, ExecutionContract, Permit, Verification, and Receipt boundaries; implement the TypeScript API, React product surfaces, SDKs, SQLite state machine, and Sentra bridge; and repeatedly test the trust boundary. The current suite contains 84 automated tests covering normal execution as well as unauthorized approval, replay, schema drift, stale contracts, malformed Agent output, and failed verification.

The human product and engineering decisions were equally explicit:

- Morph would not create a second Agent when an existing Agent could connect through a narrow protocol;
- generation may propose structure, but generated code and model output never receive execution authority;
- every consequential provider write requires an exact, user-visible approval snapshot;
- a provider success response is insufficient—Morph must read the result back before issuing a verified Receipt;
- captured traffic may describe an operation, but it is never treated as authorization to use that operation.

GPT-5.6 Terra is used in the optional runtime-Agent path through the existing Sentra Agent. For the Build Week demonstration, the Bridge requests `openai/gpt-5.6-terra` and gives the model a bounded contract, safe Capability projection, and redacted observations. GPT-5.6 may return one strict semantic JSON proposal; the Bridge validates and binds that proposal to the immutable Morph contract. The model cannot approve an action, access provider credentials, mint a Permit, call an adapter, or declare success verified.

The bundled Trip and GitHub Workflow demos remain deterministic and work without a model credential. That separation is intentional: GPT-5.6 supplies flexible semantic proposals where useful, while Morph turns accepted proposals into predictable, inspectable, user-controlled execution.

The primary Codex task ID is supplied in the Devpost submission form together with the demo video and repository URL.

## Build Week provenance

Before the submission period, the project consisted of the Morph product thesis and architecture exploration, plus a separately developed Sentra Agent. The pre-existing Sentra source is not vendored in this repository.

During the July 13–21 Build Week submission period, the project was meaningfully extended into the runnable Morph V1 contained here:

- the TypeScript Capability compiler, Registry, Workflow compiler, Experience bundler, Runtime, trusted approval host, verification engine, and Receipt model;
- the React developer and consumer surfaces, Runtime SDK, and Agent SDK;
- the deterministic Seattle Trip and GitHub analysis demos;
- the new Sentra–Morph Bridge and strict model-decision codec;
- the automated test suite, product documentation, and judge-facing setup path.

The repository was initialized after the implementation pass, so its first commit is a consolidated snapshot dated July 21. The submitted primary Codex task provides the timestamped development record and decision history for the Build Week work.

## What you can demo

### Seattle Trip Planner

The generated trip Experience collects a destination, dates, interests, budget, calendar, and timezone.

The Workflow:

1. reads a deterministic weather forecast;
2. finds matching places;
3. estimates an arrival route;
4. composes the exact calendar event;
5. stops at a trusted approval surface;
6. creates the event only after approval;
7. reads the event back and produces verification evidence.

The write is bound to the exact account, implementation, input, and preview hashes shown to the user. Editing any relevant value invalidates the approval snapshot.

### GitHub Trend Analyst

The generated GitHub Experience accepts a topic, language, recent-activity window, and result limit.

The Workflow:

1. builds an explicit repository search query;
2. calls <code>github.search_repositories</code>;
3. reads details for the leading result when one exists;
4. ranks the returned projects using adoption, activity, and contributor signals;
5. validates the final output and success assertions;
6. produces a verified read-only Receipt without an approval step.

The Capability contract mirrors a curated subset of GitHub's public REST/OpenAPI shape. For a stable offline demo, the V1 adapter reads a deterministic local snapshot—it does not call live GitHub and is not a GitHub Trending API. Empty searches stay empty, malformed provider output fails closed, and no fallback repository is invented.

## Architecture

Morph separates generation from execution:

~~~mermaid
flowchart LR
  subgraph Build["Generation and publication"]
    S["OpenAPI / authorized source"] --> C["Sanitize + Capability compiler"]
    C --> V["Definition + Package<br/>Validation + Attestation"]
    V --> R["Active private Registry"]
    B["Project brief"] --> W["Coding Agent boundary<br/>or deterministic V1 compiler"]
    R --> W
    W --> A["WorkflowPackage<br/>InteractionContract<br/>ExperienceBundle"]
    A --> G["Test gate + hash-bound ReleaseBundle"]
  end

  subgraph Run["Runtime"]
    G --> X["Sandboxed generated Experience"]
    X -- "typed proposal" --> H["Trusted Morph Host"]
    E["Existing external Agent"] -- "typed proposal" --> Q["Agent Gateway"]
    H --> T["Task + immutable ExecutionContract"]
    Q --> P["Shared Action Authority"]
    T --> P
    H -- "exact preview + user presence" --> P
    P --> O["Single-use signed Permit"]
    O --> D["Provider Adapter"]
    D --> Y["Schema checks + independent verification"]
    Y --> Z["Integrity-protected Receipt"]
  end
~~~

At runtime, both compiled Workflows and external Agents converge on the same action authority. Neither a generated page nor an Agent can directly invoke a provider, approve an effect, mint a Permit, or declare its own result verified.

## Core artifacts

| Artifact | Purpose |
| --- | --- |
| <code>CapabilityDefinition</code> | Semantic ID, typed input/output schemas, risk, auth requirements, approval policy, and verification strategy |
| <code>CapabilityPackage</code> | Exact provider implementation entry, fixtures, retry policy, and content digest |
| <code>CapabilityRelease</code> | Validated and attested private Registry entry |
| <code>WorkflowPackage</code> | Deterministic DAG, input/output schemas, locked Capability revisions, and success assertions |
| <code>InteractionContract</code> | Allowed Experience views, actions, states, and trusted-host slots |
| <code>ExperienceBundle</code> | Self-contained generated HTML bound to a Runtime SDK ABI and content hash |
| <code>ReleaseBundle</code> | Immutable binding between Workflow, InteractionContract, Experience, and ABI |
| <code>ExecutionContract</code> | Task-level frozen snapshot of authority, budgets, capabilities, and expected output |
| <code>Receipt</code> | Integrity-protected record of actions, approvals, invocations, evidence, and final outcome |

These artifacts—not prompts or model memory—are Morph's durable product assets.

## Quick start

### Requirements

- Node.js 22.5 or newer; Morph uses the built-in SQLite module
- npm

### Start the development environment

~~~bash
npm ci
npm run dev
~~~

This starts:

| Service | URL |
| --- | --- |
| Product UI | http://localhost:5173 |
| Morph API | http://127.0.0.1:8787/api/v1 |
| API health | http://127.0.0.1:8787/api/v1/health |

Vite proxies <code>/api</code> to the Morph API. Local data is stored in <code>.morph/morph.db</code> by default; set <code>MORPH_DB_PATH</code> to use another location.

The Trip and GitHub Workflow demos work without an external Agent or provider credential.

### Publish the complete demo

In another terminal:

~~~bash
curl -fsS -X POST http://127.0.0.1:8787/api/v1/demo/bootstrap
~~~

The endpoint is idempotent. It prepares:

- 3 sanitized OpenAPI sources;
- 8 active Capability releases;
- 2 tested and published Workflow/Experience releases.

Then open http://localhost:5173/runtime and choose:

- **GitHub Trend Analyst** for a read-only, automatically verified run;
- **Seattle Trip Planner** to inspect the read context and exact approval boundary.

To seed only the Capability packs:

~~~bash
curl -fsS -X POST http://127.0.0.1:8787/api/v1/demo/capabilities/bootstrap
~~~

### Demo Capability Registry

| Capability | Risk | Demo implementation |
| --- | --- | --- |
| <code>calendar.create_event@1.0.0</code> | Reversible write | Deterministic local calendar |
| <code>calendar.get_event@1.0.0</code> | Read | Deterministic local calendar |
| <code>calendar.list_events@1.0.0</code> | Read | Deterministic local calendar |
| <code>weather.get_forecast@1.0.0</code> | Read | Deterministic Trip fixture |
| <code>places.search@1.0.0</code> | Read | Deterministic Trip fixture |
| <code>routes.estimate@1.0.0</code> | Read | Deterministic Trip fixture |
| <code>github.search_repositories@1.0.0</code> | Read | GitHub-shaped offline snapshot |
| <code>github.get_repository@1.0.0</code> | Read | GitHub-shaped offline snapshot |

Inspect the live state with:

~~~bash
curl -fsS http://127.0.0.1:8787/api/v1/capability-registry
curl -fsS http://127.0.0.1:8787/api/v1/workflow-projects
curl -fsS http://127.0.0.1:8787/api/v1/release-bundles
~~~

### Production-style local build

~~~bash
npm run build
npm start
~~~

Express serves both the compiled UI and API at http://127.0.0.1:8787. The default host is loopback-only; override <code>HOST</code> and <code>PORT</code> only after considering the V1 trust limitations below.

## Product surfaces

| Route | Purpose |
| --- | --- |
| <code>/</code> | Product overview and demo entry points |
| <code>/capabilities</code> | Import, sanitize, generate, validate, attest, and release platform operations |
| <code>/workflows</code> | Create, generate, test, preview, and publish Workflow/Experience releases |
| <code>/runtime</code> | Run generated Experiences, inspect progress, approve exact effects, and read Receipts |
| <code>/agent-integration</code> | Inspect the external Runtime Agent Gateway configuration and boundary |

## Trust model

### Generated Experience

An Experience is a content-addressed HTML artifact loaded in an opaque-origin iframe with <code>sandbox="allow-scripts"</code>. Its CSP disables network access and native form submission. It can only send protocol-v1 typed proposals declared by the active InteractionContract.

The host and server revalidate the complete Release graph before creating a Task. The iframe never receives:

- provider credentials or connection handles;
- approval mutation authority;
- signed Permits;
- trusted-session material;
- verifier controls;
- a direct Capability invocation API.

### Approval and execution

Trusted approval mutation requires:

- a short-lived signed <code>HttpOnly</code>, <code>SameSite=Strict</code> session;
- an in-memory CSRF token;
- an allowlisted concrete Origin;
- a one-time user-presence challenge;
- the exact snapshot and preview hashes.

Provider execution requires a signed, single-use Permit bound to the immutable ExecutionContract and resolved Capability implementation.

### Verification

Provider output is checked against the locked Capability output schema before an invocation can succeed.

Read-only Workflows additionally verify:

- every Capability-node result;
- the final Workflow output schema;
- each declared success assertion;
- the binding between the analysis and the permit-bound read results.

Only a successful <code>VerificationRun</code> may create strong evidence and a verified Receipt. Schema drift or malformed output stops the Task and produces a failed Receipt.

### Trusted Host limitation

The trusted-host session is a localhost isolation boundary between the Morph host page and a generated sandbox. It is not end-user authentication, organization membership, tenant isolation, or RBAC. Do not expose this V1 approval surface beyond loopback without adding production identity and authorization.

## Runtime SDK boundaries

[src/runtime-sdk/client.ts](src/runtime-sdk/client.ts) exposes two deliberately different clients:

- <code>MorphRuntimeClient</code> can create, start, observe, cancel, and read Workflow Tasks;
- <code>MorphTrustedHostClient</code> adds approval decisions and must only be instantiated by the Morph-owned host.

The frontend Experience bridge is narrower still: the current generated bundles may only propose <code>trip.submit</code> or <code>github.discover</code>.

## External Agent integration

Morph does not require a second Agent implementation. The Runtime Agent Gateway lets an existing Agent operate inside the same execution and verification boundary.

The external Agent may:

- read its immutable AgentExecutionContract;
- inspect an allowlisted, task-scoped Capability catalog;
- poll redacted events with an opaque cursor;
- submit one monotonic, idempotent proposal at a time;
- request a trusted-host handoff;
- read the terminal Receipt summary.

It may not:

- approve or reject an effect;
- access provider credentials or connection handles;
- issue or claim Permits;
- call a Provider Adapter directly;
- invoke verification-only Capabilities;
- mark a Task verified.

The active V1 decision kinds are <code>action_proposal</code>, <code>handoff_request</code>, and <code>completion_proposal</code>. <code>input_request</code> and <code>connection_request</code> are reserved contract types and fail closed with <code>501 AgentDecisionKindNotAvailable</code>.

### Enable the Agent Gateway

The Workflow demos do not require this configuration. To enable external Agent task creation:

~~~bash
cp .env.example .env
# Replace every placeholder with a high-entropy server-only value.
npm run dev
~~~

The server automatically loads the repository-root <code>.env</code>. Never place server secrets behind a <code>VITE_</code> prefix.

Check the integration state:

~~~bash
curl -fsS http://127.0.0.1:8787/api/v1/integrations/agent
~~~

The Gateway is ready only when the response reports <code>configured: true</code>.

[src/agent-sdk/client.ts](src/agent-sdk/client.ts) implements bootstrap authentication, task-scoped token caching, one-time token refresh, catalog/contract reads, proposal submission, event polling, trusted-surface handoff, and Receipt reads.

The build-time Coding Agent adapter is a separate, reserved boundary. Its factory routes remain unconfigured and fail closed in V1; local Capability, Workflow, and Experience generation uses deterministic compilers and templates.

## Optional Sentra bridge

[integrations/sentra-morph](integrations/sentra-morph) contains a separate Python sidecar for connecting an existing Sentra deployment to the Morph Runtime Agent Gateway.

The Build Week runtime-Agent demonstration uses the existing Sentra Agent with `SENTRA_MODEL=openai/gpt-5.6-terra`. The model produces only the semantic portion of a proposal; Morph-owned contract hashes, sequences, idempotency keys, approvals, Permits, provider calls, verification, and Receipts remain outside model control. No model or provider credential is committed to this repository.

The Bridge:

- asks Sentra for one bounded semantic decision at a time;
- validates and durably replays that decision;
- submits only typed proposals to Morph;
- never maps Morph to Sentra's synchronous ToolRuntime;
- cannot approve actions or declare verification.

Morph does not start the Sentra API, Sentra Worker, or Bridge as part of <code>npm run dev</code>. See [integrations/sentra-morph/README.md](integrations/sentra-morph/README.md) for setup and verification.

## Repository map

~~~text
src/
  core/
    capability/       OpenAPI sanitization, generation, validation, Registry
    workflow/         Workflow and Experience compilation, testing, publication
    experience/       Self-contained bundles and Experience action validation
    runtime/          Task state machine, action authority, Permits, verification
    trusted-host/     Local trusted session, CSRF, Origin and presence checks
    agent/            External Agent contracts, auth, gateway and build-time boundary
    demo/             Idempotent complete-demo bootstrap
    storage/          SQLite entity and event store
  runtime-sdk/        Consumer Runtime and trusted-host clients
  agent-sdk/          External Agent proposal client
  server/             Express API and production static host
  web/                React developer console and consumer runtime
integrations/
  sentra-morph/       Optional Sentra-to-Morph sidecar
tests/                Capability, Workflow, Experience, Runtime, Agent and E2E tests
~~~

## Development commands

~~~bash
npm run typecheck   # strict frontend and server TypeScript checks
npm test            # complete Vitest suite
npm run test:watch  # watch mode
npm run build       # client and server production build
npm run check       # typecheck + test + build
~~~

## Deliberate V1 limits

- Only OpenAPI 3.x sources can be deterministically generated into executable Capability candidates. HAR and manual inputs are sanitized source records only.
- Captured traffic is not authorization. A HAR may describe an observed request but cannot grant permission or replace a provider's auth model.
- The bundled Calendar, Trip, and GitHub adapters are deterministic local demos. Real network adapters, OAuth connections, credential vaulting, and provider-specific production policies remain future work.
- The GitHub demo is an offline public-API-shaped snapshot, not live GitHub data.
- The active deterministic Workflow templates are Trip planning and GitHub repository analysis. General build-time Coding Agent transport remains an explicit extension point.
- The trusted host protects a local browser boundary, not a production human or tenant identity.
- The SQLite entity/event store is synchronous and single-process. Durable workers, distributed leases, crash reconciliation, and key rotation are future work.
- Multi-Capability publication follows dependency order but is not one distributed transaction.
- The Trip compiler uses fixed UTC hours; it is not yet a full IANA timezone-aware scheduler.
- Production-grade receipt signing and external transparency proofs are not implemented.

## More documentation

- [MORPH_PRODUCT_TECHNICAL_DESIGN_V1.md](MORPH_PRODUCT_TECHNICAL_DESIGN_V1.md) — product and technical design
- [TECHNICAL_ARCHITECTURE.md](TECHNICAL_ARCHITECTURE.md) — detailed technical architecture
- [PLATFORM_FUNCTIONAL_BLUEPRINT.md](PLATFORM_FUNCTIONAL_BLUEPRINT.md) — platform module blueprint
- [integrations/sentra-morph/README.md](integrations/sentra-morph/README.md) — optional Sentra bridge

## Submission materials

- [submission/DEVPOST_SUBMISSION.md](submission/DEVPOST_SUBMISSION.md) — field-ready Devpost copy
- [submission/DEMO_SCRIPT.md](submission/DEMO_SCRIPT.md) — narrated three-minute demo script and shot list
- [submission/JUDGE_GUIDE.md](submission/JUDGE_GUIDE.md) — shortest reproducible judge walkthrough
- [submission/SUBMISSION_CHECKLIST.md](submission/SUBMISSION_CHECKLIST.md) — final eligibility, security, and link checklist

## License

Morph is released under the [MIT License](LICENSE).

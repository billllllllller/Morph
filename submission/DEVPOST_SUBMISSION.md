# Morph — Devpost Submission Copy

> Copy-ready draft for OpenAI Build Week. Replace every bracketed placeholder before submission.

## Submission details

- **Project name:** Morph
- **Category:** Apps for Your Life
- **Tagline:** Software that assembles around your goal—and proves what it did.
- **Repository:** [REPOSITORY URL]
- **Live demo:** [DEMO URL]
- **Public demo video:** [VIDEO URL]
- **Codex `/feedback` session ID:** [FEEDBACK SESSION ID]

## One-sentence pitch

Morph turns a personal goal into a visible workflow and purpose-built interface, constrains every action to typed capabilities, asks before consequential changes, and verifies the outcome with an inspectable receipt.

## Short description

AI agents are flexible, but their plans and actions can be hard to predict. Morph converts the durable part of an agentic experience into explicit artifacts: typed Capabilities, a deterministic Workflow, a generated Experience, an immutable execution contract, and a verified Receipt. The Hackathon V1 demonstrates this with a Seattle trip planner that pauses before a local calendar write and a read-only GitHub repository analyst backed by a deterministic offline snapshot.

## Inspiration

Today's agents are often asked to do something broad—“plan my trip,” “organize my week,” or “find the best tools for this project”—and then disappear into a chat transcript while deciding which services to call and what to change. That makes powerful automation feel opaque at exactly the moments when users need confidence.

We wanted software to assemble around the user's goal instead. The interface should expose the plan. The user should be able to review the exact effect before it happens. The system—not the model—should decide what is authorized, execute it through a known implementation, and check whether the claimed result is real.

That led to Morph: a boundary between creative agent generation and predictable software execution. Our longer-term thesis is that any authorized platform can become a set of agent-ready capabilities and any user goal can become a purpose-built workflow. The V1 proves the complete pattern with two deliberately bounded, deterministic templates rather than claiming arbitrary production integrations.

## What it does

Morph has a production side and a consumption side.

On the production side, a developer can:

1. import and sanitize an OpenAPI 3.x source;
2. compile platform operations into typed, versioned Capability definitions and implementation packages;
3. validate and publish those Capabilities into a private Registry;
4. turn a project brief into one of the V1 Workflow and Experience templates;
5. inspect the Workflow DAG, locked Capability revisions, approval boundary, and generated interface; and
6. test and publish a content-addressed Release Bundle.

On the consumption side, a user can:

1. choose a published Workflow;
2. complete its purpose-built interface;
3. follow visible execution progress;
4. review and approve or reject an exact consequential effect;
5. see provider execution and independent verification; and
6. inspect an integrity-protected Receipt containing the final outcome and evidence.

The V1 includes two end-to-end examples:

- **Seattle Trip Planner:** reads deterministic weather, place, and route fixtures; composes an exact event; pauses at a Morph-owned approval surface; writes only to a deterministic local calendar after approval; reads the event back; and produces verification evidence.
- **GitHub Trend Analyst:** builds an explicit repository query, reads a curated GitHub REST/OpenAPI-shaped offline snapshot, ranks matching repositories from public-style signals, validates the result, and produces a verified read-only Receipt without requesting approval.

Generated Experiences run in sandboxed, opaque-origin iframes with network access disabled. They can submit only the typed proposals declared by their Interaction Contract. They never receive provider credentials, approval authority, signed execution permits, or verifier controls.

Morph also exposes an Agent Gateway. An existing external agent can inspect a task-scoped contract and allowlisted Capability catalog, then submit typed action, handoff, or completion proposals. The agent cannot approve an effect, invoke a provider directly, mint a permit, or declare success.

## How we built it

We separated generation, publication, and execution into explicit layers:

- **Capability Factory:** sanitizes OpenAPI inputs and produces typed Capability definitions, implementation packages, validation runs, attestations, releases, and Registry entries.
- **Workflow and Experience compiler:** creates a deterministic DAG, Interaction Contract, self-contained HTML Experience, test results, and immutable Release Bundle. V1 generation uses two local templates: Trip planning and GitHub repository analysis.
- **Consumer Runtime:** freezes a task-level Execution Contract, resolves locked Capability versions, executes the DAG, validates inputs and outputs, and records events.
- **Action Authority:** evaluates policy, creates the exact preview shown to the user, binds approval to account/implementation/input/preview hashes, and issues a signed single-use Permit only after a valid decision.
- **Verification and Receipts:** checks read-only Workflow assertions or performs a separate readback after a write, then records an integrity-protected Receipt. A model cannot mark its own work verified.
- **Runtime SDK and sandbox bridge:** lets generated interfaces create and observe tasks through a narrow protocol, while approval mutations remain available only to the Morph-owned trusted host.
- **External Agent Gateway and Sentra Bridge:** lets our existing Sentra agent propose bounded decisions without inheriting effect authority from Morph.

The main application is a React and TypeScript frontend with an Express API and Node's built-in SQLite store. Contracts are validated with Zod and JSON Schema-style checks. Content hashes and HMAC signatures bind published artifacts, permits, sessions, and receipts. The optional Sentra bridge is a separate Python/FastAPI service with durable SQLite coordination and strict Pydantic validation.

We made the baseline judge path deterministic and credential-free. The calendar, trip, and GitHub-shaped provider adapters are local fixtures, so the entire trust flow can be evaluated repeatedly without mutating a real account or depending on a changing third-party API.

## How Codex and GPT-5.6 were used

### Codex

Codex was our primary implementation partner during Build Week. We used it to turn an earlier product concept into a working V1: pressure-test the architecture, define the Capability/Workflow/Experience/Execution contracts, implement the TypeScript frontend and backend, build the Runtime and SDK boundaries, connect the Sentra bridge, write and debug tests, inspect real browser behavior, and iterate on both the Workflow Studio and consumer experience.

The most valuable part was not one-shot code generation. Codex helped us repeatedly turn ambiguous product intent into explicit, testable decisions—for example, separating a generated iframe from the trusted approval host, distinguishing read-only completion from write verification, and showing real Workflow dependencies rather than a misleading linear diagram. We used browser-level feedback to refine desktop and mobile interactions and used the automated suite to catch regressions across the trust boundary.

Codex session evidence: **[FEEDBACK SESSION ID]**

### GPT-5.6

GPT-5.6 supplies runtime judgment through our existing Sentra agent, connected to Morph by the optional Sentra–Morph Bridge. In the demonstrated local setup, Sentra is configured with:

```text
SENTRA_MODEL=openai/gpt-5.6-terra
```

For each step, GPT-5.6 receives a bounded prompt containing the immutable task contract, the allowlisted Capability catalog, and redacted observations. It returns exactly one semantic JSON decision: an action proposal, a request to hand control to the trusted user surface, or a completion proposal. The Bridge strictly validates that output, adds contract hashes, revisions, monotonic sequence numbers, and idempotency keys, persists it, and submits the typed proposal to Morph.

This division is intentional. GPT-5.6 provides flexible reasoning about the next useful step; Morph owns deterministic authority. GPT-5.6 never receives provider credentials, approves a change, calls a provider directly, issues a Permit, or declares its own result verified. The core Trip and GitHub Workflow demos also run without Sentra, which keeps the V1 reproducible while preserving a real integration path for agent-driven execution.

## Challenges we ran into

### Keeping agent flexibility without giving the model authority

The hardest design problem was deciding where intelligence ends and authority begins. We introduced immutable execution contracts, allowlisted Capability catalogs, typed proposals, exact approval snapshots, and signed single-use Permits so an agent can suggest the next step without silently expanding its permissions.

### Making approval specific enough to mean something

A generic “Allow” button is not a strong safety boundary. Morph binds approval to the concrete account, Capability implementation, normalized input, effect preview, and policy snapshot. Any relevant change invalidates that approval.

### Verifying outcomes instead of trusting successful API responses

For writes, Morph performs a separate readback and compares the observed result with the approved effect. For read-only Workflows, it validates every Capability result, the final output schema, declared success assertions, and the binding between analysis and permit-bound reads.

### Letting generated UI remain useful but untrusted

The Experience needs enough freedom to present a purpose-built interaction, but it must not become an authority surface. We used a self-contained sandboxed HTML artifact, a narrow postMessage protocol, CSP restrictions, host-side contract validation, and separate trusted-host credentials.

### Producing a stable hackathon demo without overstating integrations

Live provider APIs introduce OAuth, rate limits, network instability, and changing data. We built deterministic local adapters that preserve provider-shaped contracts and the complete approval/verification lifecycle. The UI and documentation label them as offline fixtures; they are not presented as live GitHub or calendar integrations.

## Accomplishments that we're proud of

- A complete V1 vertical slice spanning Capability creation, Workflow generation, Experience generation, publication, execution, approval, verification, and Receipts.
- Two published, end-to-end Workflow/Experience demos with eight active demo Capability releases.
- A generated-interface boundary where the iframe can propose an action but cannot execute, approve, or verify it.
- Exact-effect approval with user-presence, session, CSRF, origin, snapshot, and preview checks.
- Immutable Capability locks and Release Bundles that fail closed when content or implementation bindings drift.
- Verified completion for both read-only analysis and a write-plus-readback flow.
- A real external Agent Gateway plus a durable Sentra bridge that keeps GPT-5.6's semantic decisions separate from Morph's action authority.
- Automated TypeScript and Python coverage across Capability generation, Workflow compilation, SDKs, runtime execution, agent authentication, replay/idempotency, approval, verification, and end-to-end flows.
- A responsive Workflow Studio and consumer Runtime that make the build and run lifecycle visible instead of hiding it inside chat.

## What we learned

First, the safest useful agent architecture is not “let the model do everything.” It is “let the model decide within a small semantic space, then let deterministic software authorize and execute.” Models are excellent at interpreting intent and choosing among options; they should not be the source of truth for permissions or outcomes.

Second, approval is a data-binding problem as much as a UI problem. Users can only make a meaningful decision when the interface shows the concrete effect, and the runtime must guarantee that the approved bytes are the executed bytes.

Third, verification should be designed alongside execution. A successful transport response is not proof that the user's goal was achieved. Readback capabilities, result schemas, assertions, and evidence need to be first-class parts of the Workflow contract.

Finally, generated interfaces change the relationship between people and agents. Chat is useful for expressing an uncertain goal; a purpose-built interface is better for reviewing a plan, supplying structured inputs, approving a specific consequence, and understanding the result.

## What's next for Morph

1. Replace the local adapters with OAuth-backed provider connections, credential vaulting, and provider-specific production policies.
2. Activate the build-time Coding Agent transport so new Capabilities, Workflows, and Experiences can be generated beyond the two V1 templates, then pass the same validation and publication gates.
3. Add production identity, organizations, tenant isolation, RBAC, audit export, and stronger human-authentication ceremonies for approvals.
4. Move execution to durable workers with leases, retries, reconciliation, and key rotation.
5. Add production-grade receipt signing and externally verifiable transparency proofs.
6. Expand scheduling, including full IANA timezone handling, and add richer composable user-facing workflow templates.
7. Let users revise generated Workflows visually while preserving typed contracts and capability locks.

## Technologies used

- GPT-5.6 through an existing Sentra agent (`openai/gpt-5.6-terra` in the demonstrated local configuration)
- Codex
- TypeScript
- React 19
- Vite 7
- Node.js 22.5+
- Express 5
- Node built-in SQLite
- Zod and JSON Schema-style contract validation
- Sandboxed HTML Experiences and `postMessage`
- SHA-256 content hashing and HMAC-signed integrity records
- Vitest, Supertest, and jsdom
- Python 3.9+
- FastAPI, Pydantic, HTTPX, and Uvicorn
- Pytest and Ruff
- OpenAPI 3.x

## Why Morph belongs in “Apps for Your Life”

Morph is infrastructure in service of a personal experience, not infrastructure as the end product. Its central interaction starts with a goal from everyday life and assembles the right workflow and interface around that person. The Seattle demo coordinates dates, weather, places, routes, budget, and a calendar consequence in one reviewable flow. The user—not the agent—remains in control of the consequential step and receives evidence afterward.

The same pattern applies to the long tail of tasks that do not deserve another permanent app: planning an outing, coordinating a family schedule, researching a purchase, preparing a move, or organizing a recurring responsibility. Morph's promise is software shaped around the user's immediate goal, with the predictability and control of an ordinary application.

## Judge testing instructions

### Recommended local path (no credentials required)

Requirements: Node.js 22.5 or newer and npm.

```bash
git clone [REPOSITORY URL]
cd Morph
npm ci
npm run dev
```

In a second terminal, publish the complete deterministic demo:

```bash
curl -fsS -X POST http://127.0.0.1:8787/api/v1/demo/bootstrap
```

Then open [http://localhost:5173/runtime](http://localhost:5173/runtime).

### Path A — verified read-only analysis

1. Choose **GitHub Trend Analyst**.
2. Enter `agents` for Topic.
3. Leave Language empty, choose **Last 30 days**, and choose **Top 5**.
4. Select **Discover projects**.
5. Observe the visible Workflow progress, deterministic repository ranking, and verified Receipt. No approval is requested because every Capability in this Workflow is read-only.

The data is a curated offline GitHub-shaped snapshot, not live GitHub data.

### Path B — exact-effect approval and readback

1. Choose **Seattle Trip Planner**.
2. Enter `Seattle`, start date `2026-08-01`, end date `2026-08-02`, budget `600`, calendar `Personal`, interests `food, neighborhoods, views`, and timezone `America/Los_Angeles`.
3. Select **Prepare workflow**.
4. Inspect the exact proposed calendar effect in the trusted Morph panel.
5. Choose either **Don't allow** to confirm the workflow stops without a write, or **Approve and continue** to execute the deterministic local calendar adapter.
6. After approval, inspect the independent calendar readback and verified Receipt.

This path changes only the repository's local demo database; it does not access a real calendar.

### Optional surfaces

- Open [http://localhost:5173/workflows](http://localhost:5173/workflows) to inspect the production lifecycle, real DAG dependencies, Capability locks, approval gate, tests, Experience preview, and published Release Bundle.
- Open [http://localhost:5173/capabilities](http://localhost:5173/capabilities) to inspect the Capability Factory and Registry.
- Open [http://localhost:5173/agent-integration](http://localhost:5173/agent-integration) to inspect the external Agent Gateway boundary.

The optional GPT-5.6/Sentra path requires a separately running existing Sentra deployment, server-side credentials, and the Python bridge under `integrations/sentra-morph`. It is not started by `npm run dev`; the public repository intentionally contains no credentials. See the repository's Sentra–Morph Bridge README for the setup and verification commands.

## Build Week provenance

Before Build Week, we had the initial Morph product idea and an existing Sentra agent. During Build Week, we designed and implemented the Morph V1 repository: the Capability Factory, deterministic Workflow and Experience compilers, Registry and publication model, Runtime, trusted approval host, verification and Receipts, frontend and Agent SDKs, Runtime Agent Gateway, Sentra–Morph Bridge, both end-to-end demos, automated tests, product UI, and documentation.

The pre-existing Sentra agent remains a separate agent system. Morph does not claim it as new and does not reimplement it; the new Bridge constrains its GPT-5.6 decisions to Morph's task-scoped contracts and authority boundary.

## Optional social blurb

We built **Morph** for OpenAI Build Week: software that assembles around your goal—and proves what it did.

Morph turns a goal into a visible workflow and purpose-built interface, constrains agents to typed capabilities, previews consequential actions for approval, and independently verifies the result. Our V1 demonstrates a reviewable Seattle trip workflow and a verified, read-only GitHub project analyst, with GPT-5.6 reasoning through Sentra while Morph retains execution authority.

[DEMO URL] · [VIDEO URL] · [REPOSITORY URL]

#OpenAIBuildWeek #GPT56 #Codex #AIAgents

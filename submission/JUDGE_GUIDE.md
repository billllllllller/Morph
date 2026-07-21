# Morph Judge Guide

This is the shortest reproducible path for evaluating Morph from a fresh checkout. The core Trip and GitHub demos are deterministic, require no API key, and do not require Sentra or a model service.

## What this build demonstrates

Morph turns published, version-locked Capabilities into a visible Workflow and a sandboxed task-specific Experience. Runtime actions pass through Morph-owned policy, approval, Permit, provider-adapter, verification, and Receipt boundaries. The two prepared demos exercise both important paths:

- **Seattle Trip Planner:** read context, preview an exact write, require trusted approval, execute, read back, and issue a verified Receipt.
- **GitHub Trend Analyst:** perform bounded read-only discovery and analysis, verify the result, and issue a Receipt without an approval step.

## System requirements

- Node.js **22.5 or newer** (`node --version`); Morph uses Node's built-in SQLite module.
- npm, supplied with Node.js.
- A desktop browser with JavaScript enabled.
- `curl` for the one-time demo bootstrap request.
- Local ports **5173** and **8787** available.

No `.env` file, provider credential, Agent credential, Python environment, Sentra service, or GPT-5.6 credential is needed for the core walkthrough.

## Fastest local test path

From the repository root:

```bash
npm ci
npm run dev
```

Leave that terminal running. It starts the React UI at `http://localhost:5173` and the Morph API at `http://127.0.0.1:8787/api/v1`.

In a second terminal, verify the API and idempotently publish the prepared demo artifacts:

```bash
curl -fsS http://127.0.0.1:8787/api/v1/health
curl -fsS -X POST http://127.0.0.1:8787/api/v1/demo/bootstrap
```

The bootstrap can be run more than once. It prepares three sanitized sources, eight active Capability releases, and two active published Workflow/Experience releases. Then open:

- Product overview: `http://localhost:5173/`
- Workflow production view: `http://localhost:5173/workflows`
- Consumer runtime: `http://localhost:5173/runtime`

For a full code-level check, stop the development processes and run:

```bash
npm run check
```

At the submitted V1 snapshot this runs strict frontend/server type checks, 84 Vitest tests, and the production client/server build.

## Demo A: Seattle Trip Planner

1. Open `http://localhost:5173/runtime`.
2. Select **Seattle Trip Planner**. Its trust label should say **Approval required**.
3. In the sandboxed Experience, enter:

   | Field | Value |
   | --- | --- |
   | Destination | `Seattle` |
   | Start date | `2026-08-01` |
   | End date | `2026-08-02` |
   | Budget | `600` |
   | Calendar | `Personal` |
   | Interests | `food, neighborhoods, views` |
   | Timezone | `America/Los_Angeles` |

4. Choose **Prepare workflow**.

Expected observations before approval:

- Morph performs three bounded reads: weather, places, and route estimation.
- The Task stops in `waiting_for_approval`; no calendar write has occurred.
- The trusted approval surface shows provider **demo-calendar**, operation **create_event**, title **Trip to Seattle**, and location **Seattle**.
- **More context** exposes the contract-bound operation and integrity context; the generated iframe itself has no approval authority.

Choose **Approve and continue** to complete the golden path. Expected observations:

- Morph consumes a single-use Permit, writes only to the deterministic local demo calendar, and reads the event back.
- The run ends as **Verified by Morph**.
- The Receipt summary is **Calendar event created and independently read back**.
- Verification evidence includes a strong calendar-event readback and artifact/contract hashes.

The safe negative path is also observable: choose **Don't allow** instead. Morph records a cancelled/rejected outcome and does not execute the calendar write.

## Demo B: GitHub Trend Analyst

1. Return to `http://localhost:5173/runtime`.
2. Select **GitHub Trend Analyst**. Its trust label should say **Read-only**.
3. Enter:

   | Field | Value |
   | --- | --- |
   | Topic | `AI agents` |
   | Language | `Python` |
   | Recent activity | `Last 30 days` |
   | Results | `Top 5` |

4. Choose **Discover projects**.

Expected observations:

- The workflow builds an explicit repository query, performs bounded public-read-shaped search/detail calls, and produces a non-empty ranked analysis from the bundled snapshot.
- During the published judging window, the prepared data includes matching Python projects such as `langchain-ai/langchain` and `microsoft/autogen`.
- No approval is requested because the workflow is read-only.
- The run ends as verified, with the Receipt summary **GitHub repository discovery completed from bounded public reads** and strong verification evidence.

This is a deterministic offline GitHub-shaped snapshot, not live GitHub Trending and not a network call to GitHub. Empty searches remain empty; Morph does not invent a fallback result.

## Optional Agent and GPT-5.6 evidence

The core walkthrough above intentionally does not depend on an Agent. It proves that an accepted Workflow can execute predictably even when a model service is unavailable.

The repository also includes:

- the external Agent Gateway and task-scoped SDK under `src/core/agent` and `src/agent-sdk`;
- the independently tested Sentra–Morph sidecar under `integrations/sentra-morph`;
- a strict decision codec that permits an external model-backed Agent to submit semantic `action_proposal`, `handoff_request`, or `completion_proposal` decisions without receiving approval, credential, Permit, provider-call, or verification authority.

The Build Week GPT-5.6 path is optional and externally configured through the existing Sentra deployment; `npm run dev` does not start Sentra, its Worker, or the Bridge. Reviewers do not need to provision that stack to test Morph V1. See [`../integrations/sentra-morph/README.md`](../integrations/sentra-morph/README.md) for the optional integration contract and [`../README.md`](../README.md) for the submitted Codex/GPT-5.6 provenance. The deterministic Trip run must not be represented as having been driven by Sentra or GPT-5.6.

## Safe demo limitations

- All bundled Calendar, Trip, and GitHub adapters use deterministic local data. No personal calendar is connected, no live GitHub request is made, and no real-world external side effect occurs.
- The generated Experience runs in an opaque-origin sandbox with network access disabled and communicates through a narrow typed host protocol.
- The trusted-host session isolates the Morph-owned localhost page from generated content. It is **not** production user authentication, tenant isolation, RBAC, or organization membership.
- The server defaults to loopback. Do not expose this V1 approval surface publicly without adding production identity and authorization.
- State is stored in the local `.morph/morph.db` SQLite database. The demo bootstrap is idempotent, so a reviewer can safely run it again.
- Workflow generation is deterministic and currently supports the prepared Trip and GitHub templates. The general build-time Coding Agent transport remains an explicit extension point.
- The Agent Integration page may report **Gateway not configured** in the credential-free core setup. That is expected and does not affect either Workflow demo.

## Troubleshooting

- If the UI shows no runnable workflows, rerun the `POST /api/v1/demo/bootstrap` command above and refresh `/runtime`.
- If the UI cannot reach the API, confirm that both `api` and `web` processes from `npm run dev` are still running and that ports 8787 and 5173 were free at startup.
- If Node reports that `node:sqlite` is unavailable, upgrade to Node 22.5 or newer.
- Do not add Agent secrets merely to clear a **Gateway not configured** label; they are unrelated to the core demos.

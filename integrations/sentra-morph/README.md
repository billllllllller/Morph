# Sentra–Morph Bridge

This sidecar connects an existing Sentra deployment to Morph without turning
Sentra's synchronous ToolRuntime into an effect authority.

- Sentra receives a bounded prompt and returns one semantic JSON decision.
- The Bridge validates that decision and adds contract hash, revision,
  monotonic sequence, and a stable idempotency key.
- Morph alone performs policy checks, approval, Permit issuance, provider
  execution, readback verification, and Receipt creation.
- A write pauses at Morph's trusted-host URL. The Bridge can observe approval
  results, but it has no approval endpoint or trusted-session credential.

## Durable flow

```text
create Morph task (idempotent)
  -> persist contract, catalog, cursor and next sequence
  -> create one short Sentra run (idempotent)
  -> parse strict semantic JSON
  -> persist exact Morph decision before sending
  -> submit/replay the same decision until acknowledged
  -> poll redacted Morph events
  -> wait for trusted approval, or start the next short Sentra run
  -> accept completion only with a verified Morph Receipt
```

The Bridge uses its own SQLite database. It persists task IDs, contract
bindings, Sentra run intents, decisions and opaque Morph cursors. Raw Morph task
tokens are memory-only; after restart the Bridge uses its bootstrap credential
and persisted task ID to request a new short-lived token.

## Run locally

Requirements: Python 3.9 or newer, a running Morph API, and a running Sentra API
with a Worker.

```bash
python3 -m venv .venv
.venv/bin/python -m pip install -e '.[dev]'
cp .env.example .env
set -a
source .env
set +a
.venv/bin/sentra-morph-bridge serve --port 8790
```

Create a bridged task:

```bash
curl -X POST http://127.0.0.1:8790/v1/tasks \
  -H "Authorization: Bearer $SENTRA_MORPH_BRIDGE_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "idempotencyKey": "trip-demo-1",
    "goal": "Review my calendar and schedule the approved trip planning block",
    "capabilityAllowlist": [
      "calendar.list_events@1.0.0",
      "calendar.create_event@1.0.0"
    ],
    "outputSchema": {
      "type": "object",
      "required": ["scheduled"],
      "properties": {"scheduled": {"type": "boolean"}},
      "additionalProperties": false
    }
  }'
```

The returned `trustedSurfaceUrl`, when present, is a relative Morph host URL.
Open it on the Morph web origin; never append Agent or Bridge tokens.

Endpoints:

- `POST /v1/tasks` — create or replay a bridged task.
- `GET /v1/tasks/{bindingId}` — read token-free coordination state.
- `POST /v1/tasks/{bindingId}/tick` — manually drive one step.
- `GET /v1/tasks/{bindingId}/observations` — read persisted redacted observations.
- `GET /healthz` — unauthenticated liveness only.

All `/v1/*` routes require the independent Bridge Bearer credential. Automatic
driving is enabled by default and can be disabled with
`SENTRA_MORPH_AUTO_DRIVE=false`.

Run exactly one Bridge process for this V1. Per-task submission is single-flight
inside that process; distributed Bridge leases and multi-worker coordination
are production follow-up work.

## Model output contract

Sentra must return only one JSON object, optionally inside one `json` code
fence. Authority fields are forbidden in model output.

```json
{
  "kind": "action_proposal",
  "capabilityRef": "calendar.list_events@1.0.0",
  "input": {},
  "rationaleSummary": "Read the bounded calendar before proposing a write"
}
```

Supported kinds are `action_proposal`, `handoff_request`, and
`completion_proposal`. Capability references must exactly match Morph's task
catalog. Contract, catalog and observations are bounded to 128 KiB;
observations are explicitly marked as untrusted data in every Sentra prompt.

## Verification

```bash
.venv/bin/python -m pytest -q
.venv/bin/ruff check .
```

The tests cover HTTP token refresh and redaction, Sentra SSE replay, strict
decision parsing, creation/decision crash replay, more-than-100-event cursor
pagination, read → write → approval → verified completion, and Bridge API auth.

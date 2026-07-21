from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from sentra_morph_bridge.app import _drive_loop, create_app
from sentra_morph_bridge.binding_store import BindingStore
from sentra_morph_bridge.contracts import BridgeState
from sentra_morph_bridge.controller import BridgeController, BridgeControllerError


CONTRACT_HASH = "sha256:" + "a" * 64


class RetryableResponseLost(RuntimeError):
    code = "ResponseLost"
    status = 503
    retryable = True


class FakeMorphClient:
    def __init__(self, *, lose_first_proposal_response: bool = False):
        self.events: list[dict[str, Any]] = []
        self.decisions: list[dict[str, Any]] = []
        self.accepted_by_key: dict[str, dict[str, Any]] = {}
        self.lose_first_proposal_response = lose_first_proposal_response
        self.response_lost = False
        self.approved = False
        self._event_sequence = 0

    def create_task(self, request: dict[str, Any]) -> dict[str, Any]:
        assert request["idempotencyKey"] == "trip-demo"
        self._emit("agent.task_created", {"taskId": "task_morph"})
        return {
            "taskId": "task_morph",
            "taskToken": "raw-task-token-secret",
            "expiresAt": "2030-01-01T00:00:00Z",
        }

    def refresh_task_token(self, task_id: str) -> dict[str, Any]:
        return {
            "taskId": task_id,
            "taskToken": "refreshed-task-token-secret",
            "expiresAt": "2030-01-01T00:00:00Z",
        }

    def get_contract(self, task_id: str) -> dict[str, Any]:
        assert task_id == "task_morph"
        return {
            "id": "contract_1",
            "taskId": task_id,
            "revision": 1,
            "mode": "agent",
            "status": "active",
            "goal": "Schedule the trip",
            "input": {},
            "constraints": {},
            "capabilityLock": [],
            "budgets": {
                "maxSteps": 8,
                "maxCalls": 6,
                "maxWriteCalls": 2,
                "maxDenials": 2,
                "maxDurationMs": 600_000,
            },
            "outputSchema": {"type": "object"},
            "successAssertions": ["morph.strong_effect_verified"],
            "minimumEvidenceStrength": "strong",
            "createdAt": "2026-01-01T00:00:00Z",
            "contractHash": CONTRACT_HASH,
        }

    def list_capabilities(self, task_id: str) -> dict[str, Any]:
        return {
            "taskId": task_id,
            "contractId": "contract_1",
            "contractRevision": 1,
            "contractHash": CONTRACT_HASH,
            "capabilities": [
                {"capabilityRef": "calendar.list@1.0.0"},
                {"capabilityRef": "calendar.create@1.0.0"},
            ],
        }

    def propose(self, task_id: str, decision: dict[str, Any]) -> dict[str, Any]:
        assert task_id == "task_morph"
        key = decision["idempotencyKey"]
        previous = self.accepted_by_key.get(key)
        if previous is not None:
            assert previous == decision
            return self._proposal_for(decision)
        self.accepted_by_key[key] = dict(decision)
        self.decisions.append(dict(decision))
        proposal = self._proposal_for(decision)
        if self.lose_first_proposal_response and not self.response_lost:
            self.response_lost = True
            raise RetryableResponseLost("Morph accepted the decision but the response was lost")
        return proposal

    def _proposal_for(self, decision: dict[str, Any]) -> dict[str, Any]:
        sequence = decision["decisionSequence"]
        kind = decision["kind"]
        decision_id = f"decision_{sequence}"
        if kind == "action_proposal" and sequence == 1:
            if not any(event["payload"].get("observationId") == "obs-read" for event in self.events):
                self._emit(
                    "agent.observation",
                    {
                        "observationId": "obs-read",
                        "sequence": 1,
                        "type": "read_result",
                        "data": {"output": {"events": []}},
                        "provenance": {"trust": "provider_observed", "evidenceRefs": []},
                        "observationHash": "sha256:" + "b" * 64,
                    },
                )
            return self._receipt(decision_id, "completed")
        if kind == "action_proposal":
            if not any(event["type"] == "agent.approval_required" for event in self.events):
                self._emit(
                    "agent.approval_required",
                    {
                        "decisionId": decision_id,
                        "actionIntentId": "action-write",
                        "approvalId": "approval-1",
                    },
                )
            return self._receipt(decision_id, "waiting_for_approval")
        if kind == "completion_proposal":
            self._emit(
                "agent.task_completed",
                {"decisionId": decision_id, "receiptId": "receipt_1", "outcomeStatus": "verified"},
            )
            return self._receipt(decision_id, "completed")
        return self._receipt(decision_id, "completed")

    def list_events(self, task_id: str, cursor: str | None = None) -> dict[str, Any]:
        assert task_id == "task_morph"
        if self.approved and not any(
            event["payload"].get("observationId") == "obs-verified" for event in self.events
        ):
            self._emit(
                "agent.observation",
                {
                    "observationId": "obs-verified",
                    "sequence": 2,
                    "type": "action_verified",
                    "data": {"actionIntentId": "action-write"},
                    "provenance": {
                        "trust": "morph_verified",
                        "evidenceRefs": ["evidence-strong"],
                    },
                    "observationHash": "sha256:" + "c" * 64,
                },
            )
        after = int(cursor or "0")
        page = [event for event in self.events if event["sequence"] > after][:100]
        return {
            "events": page,
            **({"nextCursor": page[-1]["cursor"]} if page else ({"nextCursor": cursor} if cursor else {})),
        }

    def open_trusted_surface(self, task_id: str) -> dict[str, Any]:
        return {
            "taskId": task_id,
            "surface": "approval",
            "status": "ready",
            "url": f"/runtime?taskId={task_id}",
        }

    def get_receipt(self, task_id: str) -> dict[str, Any]:
        return {
            "taskId": task_id,
            "outcomeStatus": "verified",
            "summary": "Verified",
            "receiptId": "receipt_1",
            "integrity": "hmac:receipt-integrity",
        }

    def approve(self) -> None:
        self.approved = True

    def _receipt(self, decision_id: str, status: str) -> dict[str, Any]:
        return {
            "decisionId": decision_id,
            "taskId": "task_morph",
            "status": status,
            "checkpointHash": "sha256:" + "d" * 64,
        }

    def _emit(self, event_type: str, payload: dict[str, Any]) -> None:
        self._event_sequence += 1
        self.events.append(
            {
                "sequence": self._event_sequence,
                "cursor": str(self._event_sequence),
                "type": event_type,
                "payload": payload,
                "createdAt": "2026-01-01T00:00:00Z",
            }
        )


class FakeSentraClient:
    def __init__(self):
        self.outputs = [
            {
                "kind": "action_proposal",
                "capabilityRef": "calendar.list@1.0.0",
                "input": {},
            },
            {
                "kind": "action_proposal",
                "capabilityRef": "calendar.create@1.0.0",
                "input": {"title": "Flight"},
                "rationaleSummary": "Create the approved calendar event",
            },
            {
                "kind": "completion_proposal",
                "output": {"scheduled": True},
                "assertionEvidence": [
                    {
                        "assertion": "morph.strong_effect_verified",
                        "observationRefs": ["obs-verified"],
                    }
                ],
            },
        ]
        self.runs: dict[str, int] = {}
        self.create_calls: list[dict[str, Any]] = []

    def create_run(
        self,
        prompt: str,
        idempotency_key: str,
        agent_name: str = "general_minimal",
        task_id: str | None = None,
        thread_id: str | None = None,
        model: str | None = None,
    ) -> dict[str, Any]:
        ordinal = int(idempotency_key.rsplit(":", 1)[-1])
        run_id = f"run_{ordinal}"
        self.runs.setdefault(run_id, ordinal - 1)
        self.create_calls.append(
            {
                "prompt": prompt,
                "idempotency_key": idempotency_key,
                "agent_name": agent_name,
                "task_id": task_id,
                "thread_id": thread_id,
                "model": model,
            }
        )
        return {
            "task_id": task_id or "sentra_task_1",
            "thread_id": thread_id or "sentra_thread_1",
            "run_id": run_id,
            "attempt_id": f"attempt_{ordinal}",
            "status": "queued",
            "events_url": f"/runs/{run_id}/events",
        }

    def get_run(self, run_id: str) -> dict[str, Any]:
        return {"run_id": run_id, "status": "completed", "error": None}

    def get_assistant_output(self, run_id: str) -> str:
        return json.dumps(self.outputs[self.runs[run_id]])

    def stop_run(self, run_id: str, reason: str | None = None) -> dict[str, Any]:
        return {"run_id": run_id, "status": "stopped", "stop_requested": True}


def make_controller(tmp_path: Path, morph: FakeMorphClient) -> tuple[BridgeController, FakeSentraClient]:
    sentra = FakeSentraClient()
    controller = BridgeController(
        store=BindingStore(tmp_path / "bridge.db"),
        morph=morph,
        sentra=sentra,
    )
    return controller, sentra


def start(controller: BridgeController):
    return controller.start_task(
        creation_key="trip-demo",
        goal="Schedule the trip",
        capability_allowlist=["calendar.list@1.0.0", "calendar.create@1.0.0"],
        output_schema={"type": "object"},
    )


def test_read_write_approval_resume_and_verified_receipt(tmp_path: Path) -> None:
    morph = FakeMorphClient()
    controller, sentra = make_controller(tmp_path, morph)

    binding = start(controller)
    assert binding.state == BridgeState.SENTRA_RUNNING

    binding = controller.tick(binding.binding_id)
    assert binding.state == BridgeState.SENTRA_RUNNING
    assert binding.current_turn == 2

    binding = controller.tick(binding.binding_id)
    assert binding.state == BridgeState.AWAITING_APPROVAL
    assert binding.trusted_surface_url == "/runtime?taskId=task_morph"

    morph.approve()
    binding = controller.tick(binding.binding_id)
    assert binding.state == BridgeState.SENTRA_RUNNING
    assert binding.current_turn == 3

    binding = controller.tick(binding.binding_id)
    assert binding.state == BridgeState.COMPLETED
    assert binding.receipt and binding.receipt["outcomeStatus"] == "verified"

    assert [decision["decisionSequence"] for decision in morph.decisions] == [1, 2, 3]
    assert all(decision["contractHash"] == CONTRACT_HASH for decision in morph.decisions)
    assert all(decision["contractRevision"] == 1 for decision in morph.decisions)
    assert len({decision["idempotencyKey"] for decision in morph.decisions}) == 3
    assert sentra.create_calls[1]["task_id"] == "sentra_task_1"
    assert sentra.create_calls[1]["thread_id"] == "sentra_thread_1"
    assert "UNTRUSTED DATA" in sentra.create_calls[2]["prompt"]

    database_bytes = (tmp_path / "bridge.db").read_bytes()
    assert b"raw-task-token-secret" not in database_bytes
    assert b"refreshed-task-token-secret" not in database_bytes


def test_lost_proposal_response_replays_exact_durable_decision(tmp_path: Path) -> None:
    morph = FakeMorphClient(lose_first_proposal_response=True)
    controller, _sentra = make_controller(tmp_path, morph)
    binding = start(controller)

    with pytest.raises(BridgeControllerError) as caught:
        controller.tick(binding.binding_id)
    assert caught.value.retryable is True
    pending = controller.store.require(binding.binding_id)
    assert pending.state == BridgeState.DECISION_PENDING
    assert pending.pending_decision is not None
    durable_decision = dict(pending.pending_decision)

    replayed = controller.tick(binding.binding_id)
    assert replayed.state == BridgeState.SENTRA_RUNNING
    assert replayed.next_decision_sequence == 2
    assert len(morph.decisions) == 1
    assert morph.accepted_by_key[durable_decision["idempotencyKey"]] == durable_decision


def test_morph_event_cursor_paginates_past_one_hundred_events(tmp_path: Path) -> None:
    morph = FakeMorphClient()
    controller, _sentra = make_controller(tmp_path, morph)
    binding = start(controller)
    for index in range(205):
        morph._emit("agent.trace", {"index": index})

    progressed = controller.tick(binding.binding_id)
    assert progressed.state == BridgeState.SENTRA_RUNNING
    assert progressed.morph_event_cursor == str(morph.events[-1]["sequence"])
    assert len(controller.store.list_events(binding.binding_id)) == len(morph.events)


def test_bridge_http_api_is_authenticated_and_token_free(tmp_path: Path) -> None:
    morph = FakeMorphClient()
    controller, _sentra = make_controller(tmp_path, morph)
    bridge_token = "bridge-api-secret-at-least-24"
    app = create_app(controller=controller, api_token=bridge_token)

    with TestClient(app) as client:
        assert client.post("/v1/tasks", json={}).status_code == 401
        response = client.post(
            "/v1/tasks",
            headers={"Authorization": f"Bearer {bridge_token}"},
            json={
                "idempotencyKey": "trip-demo",
                "goal": "Schedule the trip",
                "capabilityAllowlist": [
                    "calendar.list@1.0.0",
                    "calendar.create@1.0.0",
                ],
                "outputSchema": {"type": "object"},
            },
        )
        assert response.status_code == 202
        payload = response.json()
        assert payload["state"] == "sentra_running"
        assert payload["morphTaskId"] == "task_morph"
        assert "taskToken" not in payload
        assert "raw-task-token-secret" not in response.text


def test_auto_drive_loop_survives_idle_poll_timeouts() -> None:
    class EmptyStore:
        def list_active(self):
            return []

    class EmptyController:
        store = EmptyStore()

    async def exercise() -> None:
        stop = asyncio.Event()
        worker = asyncio.create_task(_drive_loop(EmptyController(), stop, 0.01))
        await asyncio.sleep(0.05)
        assert not worker.done()
        stop.set()
        await worker

    asyncio.run(exercise())

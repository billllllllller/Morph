from __future__ import annotations

import json
import sys
from pathlib import Path

import httpx
import pytest

PACKAGE_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(PACKAGE_ROOT / "src"))

from sentra_morph_bridge.morph_client import (  # noqa: E402
    HttpMorphAgentClient,
    MorphApiError,
)
from sentra_morph_bridge.sentra_client import (  # noqa: E402
    HttpSentraClient,
    SentraApiError,
)


def test_morph_client_uses_bootstrap_then_cached_task_token_for_full_surface() -> None:
    calls: list[tuple[str, str, str | None, object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content) if request.content else None
        calls.append(
            (
                request.method,
                str(request.url),
                request.headers.get("authorization"),
                body,
            )
        )
        path = request.url.path
        if path.endswith("/agent/tasks"):
            return httpx.Response(
                201,
                json={
                    "taskId": "task/1",
                    "taskToken": "task-secret",
                    "expiresAt": "2026-07-20T00:05:00.000Z",
                },
            )
        if path.endswith("/contract"):
            return httpx.Response(200, json={"taskId": "task/1", "kind": "contract"})
        if path.endswith("/catalog"):
            return httpx.Response(200, json={"capabilities": []})
        if path.endswith("/decisions"):
            return httpx.Response(202, json={"decisionId": "decision_1", "status": "accepted"})
        if path.endswith("/events"):
            return httpx.Response(200, json={"events": [], "nextCursor": "cursor/2"})
        if path.endswith("/trusted-surfaces/approval/open"):
            return httpx.Response(
                200,
                json={
                    "taskId": "task/1",
                    "surface": "approval",
                    "status": "ready",
                    "url": "/runtime?taskId=task%2F1",
                },
            )
        if path.endswith("/receipt"):
            return httpx.Response(200, json={"taskId": "task/1", "outcomeStatus": "verified"})
        raise AssertionError(f"unexpected request: {request.method} {request.url}")

    client = HttpMorphAgentClient(
        "https://morph.test/api/v1/",
        bootstrap_token="bootstrap-secret",
        transport=httpx.MockTransport(handler),
    )
    created = client.create_task(
        {"goal": "Plan a trip", "capabilityAllowlist": ["calendar.event.create"]}
    )
    task_id = created["taskId"]

    assert client.get_contract(task_id)["kind"] == "contract"
    assert client.list_capabilities(task_id) == {"capabilities": []}
    assert client.propose(task_id, {"kind": "handoff_request"})["decisionId"] == "decision_1"
    assert client.list_events(task_id, "cursor/1")["nextCursor"] == "cursor/2"
    surface = client.open_trusted_surface(task_id)
    assert surface["url"] == "/runtime?taskId=task%2F1"
    assert "task-secret" not in surface["url"]
    assert client.get_receipt(task_id)["outcomeStatus"] == "verified"

    assert calls[0][2] == "Bearer bootstrap-secret"
    assert all(call[2] == "Bearer task-secret" for call in calls[1:])
    assert "/agent/tasks/task%2F1/events?cursor=cursor%2F1" in calls[4][1]
    assert calls[0][3] == {
        "goal": "Plan a trip",
        "capabilityAllowlist": ["calendar.event.create"],
    }
    client.close()


def test_morph_client_refreshes_when_task_token_is_missing() -> None:
    calls: list[tuple[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append((request.url.path, request.headers["authorization"]))
        if request.url.path.endswith("/token/refresh"):
            return httpx.Response(
                201,
                json={
                    "taskId": "task_2",
                    "taskToken": "refreshed-secret",
                    "expiresAt": "2026-07-20T00:10:00.000Z",
                },
            )
        return httpx.Response(200, json={"taskId": "task_2", "revision": 1})

    client = HttpMorphAgentClient(
        "https://morph.test/api/v1",
        bootstrap_token="bootstrap-secret",
        transport=httpx.MockTransport(handler),
    )

    assert client.get_contract("task_2")["revision"] == 1
    assert calls == [
        ("/api/v1/agent/tasks/task_2/token/refresh", "Bearer bootstrap-secret"),
        ("/api/v1/agent/tasks/task_2/contract", "Bearer refreshed-secret"),
    ]
    client.close()


def test_morph_client_refreshes_only_exact_expiry_and_retries_once() -> None:
    calls: list[tuple[str, str]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append((request.url.path, request.headers["authorization"]))
        if request.url.path.endswith("/token/refresh"):
            return httpx.Response(
                201,
                json={
                    "taskId": "task_3",
                    "taskToken": "fresh-secret",
                    "expiresAt": "2026-07-20T00:10:00.000Z",
                },
            )
        return httpx.Response(
            401,
            json={
                "error": {
                    "code": "AgentTaskTokenExpired",
                    "message": "Agent task token expired",
                }
            },
        )

    client = HttpMorphAgentClient(
        "https://morph.test/api/v1",
        bootstrap_token="bootstrap-secret",
        task_tokens={"task_3": "expired-secret"},
        transport=httpx.MockTransport(handler),
    )

    with pytest.raises(MorphApiError) as caught:
        client.get_contract("task_3")

    assert caught.value.code == "AgentTaskTokenExpired"
    assert calls == [
        ("/api/v1/agent/tasks/task_3/contract", "Bearer expired-secret"),
        ("/api/v1/agent/tasks/task_3/token/refresh", "Bearer bootstrap-secret"),
        ("/api/v1/agent/tasks/task_3/contract", "Bearer fresh-secret"),
    ]
    client.close()


def test_morph_client_does_not_refresh_another_401_and_redacts_tokens() -> None:
    calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal calls
        calls += 1
        return httpx.Response(
            401,
            json={
                "error": {
                    "code": "AgentTaskTokenInvalid",
                    "message": "bad task-secret and bootstrap-secret",
                    "details": {"credential": "task-secret"},
                }
            },
        )

    client = HttpMorphAgentClient(
        "https://morph.test/api/v1",
        bootstrap_token="bootstrap-secret",
        task_tokens={"task_4": "task-secret"},
        transport=httpx.MockTransport(handler),
    )

    with pytest.raises(MorphApiError) as caught:
        client.get_contract("task_4")

    assert calls == 1
    assert caught.value.code == "AgentTaskTokenInvalid"
    assert "task-secret" not in str(caught.value)
    assert "bootstrap-secret" not in str(caught.value)
    assert caught.value.details == {"credential": "[REDACTED]"}
    client.close()


def test_sentra_client_create_get_and_stop_use_exact_safe_contract() -> None:
    calls: list[tuple[str, str, dict[str, str], object]] = []

    def handler(request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content) if request.content else None
        calls.append((request.method, str(request.url), dict(request.headers), body))
        if request.method == "POST" and request.url.path == "/runs":
            return httpx.Response(200, json={"run_id": "run/1", "status": "queued"})
        if request.method == "GET":
            return httpx.Response(200, json={"run_id": "run/1", "status": "completed"})
        return httpx.Response(200, json={"run_id": "run/1", "status": "stopped"})

    client = HttpSentraClient(
        "https://sentra.test/",
        api_key="sentra-secret",
        transport=httpx.MockTransport(handler),
    )

    client.create_run(
        "Return a concise answer",
        "morph:task-1:call-1",
        task_id="upstream-task",
        thread_id="upstream-thread",
        model="model-1",
    )
    client.get_run("run/1")
    client.stop_run("run/1", "bridge_timeout")

    create_body = calls[0][3]
    assert create_body == {
        "idempotency_key": "morph:task-1:call-1",
        "agent_name": "general_minimal",
        "input": [{"type": "text", "text": "Return a concise answer"}],
        "task_id": "upstream-task",
        "thread_id": "upstream-thread",
        "model": "model-1",
    }
    assert "metadata" not in create_body
    assert "workspace_root" not in json.dumps(create_body)
    assert all(call[2].get("x-api-key") == "sentra-secret" for call in calls)
    assert all("authorization" not in call[2] for call in calls)
    assert calls[1][1].endswith("/runs/run%2F1")
    assert calls[2][3] == {"reason": "bridge_timeout"}
    client.close()


def test_sentra_client_reads_last_assistant_message_across_replay_pages() -> None:
    calls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        calls.append(str(request.url))
        assert request.headers["accept"] == "text/event-stream"
        if request.url.params.get("after") is None:
            return httpx.Response(
                200,
                headers={"content-type": "text/event-stream"},
                text=(
                    "id: evt_1\r\n"
                    "event: assistant_message\r\n"
                    'data: {"content":"draft"}\r\n\r\n'
                    "event: replay_limit\r\n"
                    'data: {"next_cursor":"evt/1","limit":2}\r\n\r\n'
                ),
            )
        assert request.url.params["after"] == "evt/1"
        return httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            text=(
                "id: evt_2\n"
                "event: assistant_message\n"
                'data: {"content":"final answer"}\n\n'
                "event: stream_end\n"
                "data: {}\n\n"
            ),
        )

    client = HttpSentraClient(
        "https://sentra.test",
        api_key="sentra-secret",
        event_page_size=2,
        transport=httpx.MockTransport(handler),
    )

    assert client.get_assistant_output("run/1") == "final answer"
    assert len(calls) == 2
    assert "after=evt%2F1" in calls[1]
    client.close()


def test_sentra_client_requires_assistant_output_before_stream_end() -> None:
    transport = httpx.MockTransport(
        lambda _request: httpx.Response(
            200,
            headers={"content-type": "text/event-stream"},
            text="event: stream_end\ndata: {}\n\n",
        )
    )
    client = HttpSentraClient(
        "https://sentra.test",
        api_key="sentra-secret",
        transport=transport,
    )

    with pytest.raises(SentraApiError) as caught:
        client.get_assistant_output("run_1")

    assert caught.value.code == "SENTRA_ASSISTANT_OUTPUT_NOT_FOUND"
    client.close()


def test_sentra_client_parses_error_envelope_without_exposing_api_key() -> None:
    transport = httpx.MockTransport(
        lambda _request: httpx.Response(
            409,
            json={
                "error": {
                    "code": "idempotency_conflict",
                    "message": "conflict for sentra-secret",
                    "details": {"credential": "sentra-secret"},
                }
            },
        )
    )
    client = HttpSentraClient(
        "https://sentra.test",
        api_key="sentra-secret",
        transport=transport,
    )

    with pytest.raises(SentraApiError) as caught:
        client.create_run("hello", "same-key")

    assert caught.value.status_code == 409
    assert caught.value.code == "idempotency_conflict"
    assert "sentra-secret" not in str(caught.value)
    assert caught.value.details == {"credential": "[REDACTED]"}
    client.close()


def test_injected_httpx_client_is_supported_and_not_owned() -> None:
    transport = httpx.MockTransport(
        lambda _request: httpx.Response(200, json={"run_id": "run_1", "status": "completed"})
    )
    injected = httpx.Client(transport=transport)
    client = HttpSentraClient(
        "https://sentra.test",
        api_key="sentra-secret",
        client=injected,
    )

    assert client.get_run("run_1")["status"] == "completed"
    client.close()
    assert not injected.is_closed
    injected.close()


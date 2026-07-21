from __future__ import annotations

import json
from collections.abc import Iterator, Mapping
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote

import httpx

__all__ = ["SentraApiError", "HttpSentraClient"]


class SentraApiError(RuntimeError):
    """A structured Sentra API or event-stream error."""

    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        details: Any = None,
    ) -> None:
        super().__init__(f"{status_code} {code}: {message}")
        self.status_code = status_code
        self.status = status_code
        self.code = code
        self.message = message
        self.details = details


@dataclass(frozen=True)
class _SseEvent:
    event: str
    data: dict[str, Any]
    event_id: str | None = None


class HttpSentraClient:
    """Synchronous client for short Sentra runs used by the Morph bridge."""

    def __init__(
        self,
        base_url: str = "http://127.0.0.1:8088",
        *,
        api_key: str,
        timeout: float | httpx.Timeout = 35.0,
        transport: httpx.BaseTransport | None = None,
        client: httpx.Client | None = None,
        event_page_size: int = 500,
        max_event_pages: int = 100,
    ) -> None:
        if client is not None and transport is not None:
            raise ValueError("provide either client or transport, not both")
        self._base_url = base_url.rstrip("/")
        if not self._base_url:
            raise ValueError("base_url must be non-empty")
        if not isinstance(api_key, str) or not api_key or api_key != api_key.strip():
            raise ValueError("api_key must be a non-empty, trimmed string")
        if not 1 <= event_page_size <= 500:
            raise ValueError("event_page_size must be between 1 and 500")
        if max_event_pages <= 0:
            raise ValueError("max_event_pages must be positive")
        self._api_key = api_key
        self._event_page_size = event_page_size
        self._max_event_pages = max_event_pages
        self._client = client or httpx.Client(timeout=timeout, transport=transport)
        self._owns_client = client is None

    def close(self) -> None:
        if self._owns_client:
            self._client.close()

    def __enter__(self) -> HttpSentraClient:
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def create_run(
        self,
        prompt: str,
        idempotency_key: str,
        agent_name: str = "general_minimal",
        task_id: str | None = None,
        thread_id: str | None = None,
        model: str | None = None,
    ) -> dict[str, Any]:
        body: dict[str, Any] = {
            "idempotency_key": idempotency_key,
            "agent_name": agent_name,
            "input": [{"type": "text", "text": prompt}],
        }
        if task_id is not None:
            body["task_id"] = task_id
        if thread_id is not None:
            body["thread_id"] = thread_id
        if model is not None:
            body["model"] = model
        # Deliberately no metadata argument or field: the bridge cannot select
        # workspace_root or another filesystem authority.
        return self._request_json("POST", "/runs", json_body=body)

    def get_run(self, run_id: str) -> dict[str, Any]:
        return self._request_json("GET", f"/runs/{self._encoded_run_id(run_id)}")

    def stop_run(self, run_id: str, reason: str | None = None) -> dict[str, Any]:
        body = {"reason": reason} if reason is not None else {}
        return self._request_json(
            "POST",
            f"/runs/{self._encoded_run_id(run_id)}/stop",
            json_body=body,
        )

    def get_assistant_output(self, run_id: str) -> str:
        """Replay a completed run's SSE pages and return its last assistant message."""

        encoded_run_id = self._encoded_run_id(run_id)
        cursor: str | None = None
        seen_cursors: set[str] = set()
        assistant_output: str | None = None

        for _ in range(self._max_event_pages):
            params: dict[str, Any] = {"limit": self._event_page_size}
            if cursor is not None:
                params["after"] = cursor
            response = self._request(
                "GET",
                f"/runs/{encoded_run_id}/events",
                params=params,
                accept="text/event-stream",
            )

            replay_cursor: str | None = None
            stream_ended = False
            for event in _parse_sse(response.text):
                if event.event == "assistant_message":
                    content = event.data.get("content")
                    if not isinstance(content, str):
                        raise SentraApiError(
                            502,
                            "SENTRA_INVALID_ASSISTANT_EVENT",
                            "Sentra assistant_message content must be a string",
                        )
                    assistant_output = content
                elif event.event == "replay_limit":
                    next_cursor = event.data.get("next_cursor")
                    if not isinstance(next_cursor, str) or not next_cursor:
                        raise SentraApiError(
                            502,
                            "SENTRA_INVALID_REPLAY_CURSOR",
                            "Sentra replay_limit event did not include a cursor",
                        )
                    replay_cursor = next_cursor
                elif event.event == "stream_end":
                    stream_ended = True

            if stream_ended:
                if replay_cursor is not None:
                    raise SentraApiError(
                        502,
                        "SENTRA_INVALID_EVENT_STREAM",
                        "Sentra event page contained both replay_limit and stream_end",
                    )
                if assistant_output is None:
                    raise SentraApiError(
                        409,
                        "SENTRA_ASSISTANT_OUTPUT_NOT_FOUND",
                        "Sentra run ended without an assistant message",
                    )
                return assistant_output

            if replay_cursor is None:
                raise SentraApiError(
                    409,
                    "SENTRA_RUN_NOT_TERMINAL",
                    "Sentra event stream ended before stream_end",
                )
            if replay_cursor in seen_cursors:
                raise SentraApiError(
                    502,
                    "SENTRA_REPLAY_CURSOR_LOOP",
                    "Sentra repeated an event replay cursor",
                )
            seen_cursors.add(replay_cursor)
            cursor = replay_cursor

        raise SentraApiError(
            502,
            "SENTRA_EVENT_PAGE_LIMIT_EXCEEDED",
            "Sentra event replay exceeded the configured page limit",
        )

    def _request_json(
        self,
        method: str,
        path: str,
        *,
        json_body: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        response = self._request(method, path, json_body=json_body)
        try:
            payload = response.json()
        except ValueError:
            raise SentraApiError(
                502,
                "SENTRA_INVALID_RESPONSE",
                "Sentra API returned a non-JSON response",
            ) from None
        if not isinstance(payload, dict):
            raise SentraApiError(
                502,
                "SENTRA_INVALID_RESPONSE",
                "Sentra API returned an invalid JSON response",
            )
        return payload

    def _request(
        self,
        method: str,
        path: str,
        *,
        json_body: Mapping[str, Any] | None = None,
        params: Mapping[str, Any] | None = None,
        accept: str = "application/json",
    ) -> httpx.Response:
        try:
            response = self._client.request(
                method,
                f"{self._base_url}{path}",
                headers={"Accept": accept, "X-API-Key": self._api_key},
                json=dict(json_body) if json_body is not None else None,
                params=params,
            )
        except httpx.RequestError as error:
            raise SentraApiError(
                0,
                "SENTRA_TRANSPORT_ERROR",
                "Sentra API request failed",
                {"exceptionType": type(error).__name__},
            ) from None
        if response.is_error:
            raise self._api_error(response)
        return response

    def _api_error(self, response: httpx.Response) -> SentraApiError:
        code = "SENTRA_API_ERROR"
        message = f"Sentra API returned HTTP {response.status_code}"
        details: Any = None
        try:
            payload = response.json()
        except ValueError:
            payload = None
        if isinstance(payload, dict) and isinstance(payload.get("error"), dict):
            envelope = payload["error"]
            if isinstance(envelope.get("code"), str) and envelope["code"]:
                code = envelope["code"]
            if isinstance(envelope.get("message"), str) and envelope["message"]:
                message = envelope["message"]
            details = envelope.get("details")
        return SentraApiError(
            response.status_code,
            code,
            self._redact(message),
            self._redact(details),
        )

    def _redact(self, value: Any) -> Any:
        if isinstance(value, str):
            return value.replace(self._api_key, "[REDACTED]")
        if isinstance(value, Mapping):
            return {str(key): self._redact(item) for key, item in value.items()}
        if isinstance(value, list):
            return [self._redact(item) for item in value]
        if isinstance(value, tuple):
            return tuple(self._redact(item) for item in value)
        return value

    @staticmethod
    def _encoded_run_id(run_id: str) -> str:
        if not isinstance(run_id, str) or not run_id.strip():
            raise ValueError("run_id must be a non-empty string")
        return quote(run_id, safe="")


def _parse_sse(payload: str) -> Iterator[_SseEvent]:
    normalized = payload.replace("\r\n", "\n").replace("\r", "\n")
    for block in normalized.split("\n\n"):
        if not block.strip():
            continue
        event_id: str | None = None
        event_type = "message"
        data_lines: list[str] = []
        for raw_line in block.splitlines():
            if not raw_line or raw_line.startswith(":"):
                continue
            field, separator, value = raw_line.partition(":")
            if not separator:
                value = ""
            elif value.startswith(" "):
                value = value[1:]
            if field == "id":
                event_id = value
            elif field == "event":
                event_type = value
            elif field == "data":
                data_lines.append(value)
        try:
            data = json.loads("\n".join(data_lines)) if data_lines else {}
        except json.JSONDecodeError:
            raise SentraApiError(
                502,
                "SENTRA_INVALID_EVENT_DATA",
                "Sentra SSE event contained invalid JSON",
            ) from None
        if not isinstance(data, dict):
            raise SentraApiError(
                502,
                "SENTRA_INVALID_EVENT_DATA",
                "Sentra SSE event data must be a JSON object",
            )
        yield _SseEvent(event=event_type, data=data, event_id=event_id)


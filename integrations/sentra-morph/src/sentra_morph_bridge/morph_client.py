from __future__ import annotations

from collections.abc import Mapping
from typing import Any
from urllib.parse import quote

import httpx

__all__ = ["MorphApiError", "HttpMorphAgentClient"]


class MorphApiError(RuntimeError):
    """A structured Morph Agent Gateway error with credentials removed."""

    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        details: Any = None,
    ) -> None:
        super().__init__(f"{status_code} {code}: {message}")
        self.status_code = status_code
        # Compatibility with the TypeScript SDK's `status` property.
        self.status = status_code
        self.code = code
        self.message = message
        self.details = details


class HttpMorphAgentClient:
    """Synchronous HTTP client for Morph's external Agent Runtime Gateway.

    Bootstrap credentials are used only for task creation and task-token refresh.
    Task grants are retained only in this process' memory and are never placed in
    URLs, exception messages, or logs by this client.
    """

    def __init__(
        self,
        base_url: str = "http://127.0.0.1:8787/api/v1",
        *,
        bootstrap_token: str | None = None,
        task_tokens: Mapping[str, str] | None = None,
        timeout: float | httpx.Timeout = 30.0,
        transport: httpx.BaseTransport | None = None,
        client: httpx.Client | None = None,
    ) -> None:
        if client is not None and transport is not None:
            raise ValueError("provide either client or transport, not both")
        self._base_url = base_url.rstrip("/")
        if not self._base_url:
            raise ValueError("base_url must be non-empty")
        self._bootstrap_token = self._validate_token(bootstrap_token, "bootstrap_token")
        self._task_tokens: dict[str, str] = {}
        for task_id, token in (task_tokens or {}).items():
            self.remember_task_token(task_id, token)
        self._client = client or httpx.Client(timeout=timeout, transport=transport)
        self._owns_client = client is None

    def close(self) -> None:
        if self._owns_client:
            self._client.close()

    def __enter__(self) -> HttpMorphAgentClient:
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def remember_task_token(self, task_id: str, token: str) -> None:
        self._require_identifier(task_id, "task_id")
        validated = self._validate_token(token, "task_token")
        assert validated is not None
        self._task_tokens[task_id] = validated

    def forget_task_token(self, task_id: str) -> None:
        self._task_tokens.pop(task_id, None)

    def create_task(self, request: Mapping[str, Any]) -> dict[str, Any]:
        payload = self._request_json(
            "POST",
            "/agent/tasks",
            bearer=self._require_bootstrap_token(),
            json_body=dict(request),
        )
        return self._remember_grant(payload)

    def refresh_task_token(self, task_id: str) -> dict[str, Any]:
        encoded_task_id = self._encoded_identifier(task_id, "task_id")
        payload = self._request_json(
            "POST",
            f"/agent/tasks/{encoded_task_id}/token/refresh",
            bearer=self._require_bootstrap_token(),
        )
        return self._remember_grant(payload, expected_task_id=task_id)

    def get_contract(self, task_id: str) -> dict[str, Any]:
        return self._task_request(task_id, "GET", "contract")

    def list_capabilities(self, task_id: str) -> dict[str, Any]:
        return self._task_request(task_id, "GET", "catalog")

    def propose(self, task_id: str, decision: Mapping[str, Any]) -> dict[str, Any]:
        return self._task_request(
            task_id,
            "POST",
            "decisions",
            json_body=dict(decision),
        )

    def list_events(self, task_id: str, cursor: str | None = None) -> dict[str, Any]:
        params = {"cursor": cursor} if cursor is not None else None
        return self._task_request(task_id, "GET", "events", params=params)

    def open_trusted_surface(
        self,
        task_id: str,
        surface: str = "approval",
    ) -> dict[str, Any]:
        encoded_surface = self._encoded_identifier(surface, "surface")
        return self._task_request(
            task_id,
            "POST",
            f"trusted-surfaces/{encoded_surface}/open",
        )

    def get_receipt(self, task_id: str) -> dict[str, Any]:
        return self._task_request(task_id, "GET", "receipt")

    def _task_request(
        self,
        task_id: str,
        method: str,
        suffix: str,
        *,
        json_body: Mapping[str, Any] | None = None,
        params: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        encoded_task_id = self._encoded_identifier(task_id, "task_id")
        token = self._task_tokens.get(task_id)
        if token is None:
            token = str(self.refresh_task_token(task_id)["taskToken"])

        path = f"/agent/tasks/{encoded_task_id}/{suffix}"
        try:
            return self._request_json(
                method,
                path,
                bearer=token,
                json_body=json_body,
                params=params,
            )
        except MorphApiError as error:
            if error.status_code != 401 or error.code != "AgentTaskTokenExpired":
                raise

        # The exact expiry response gets one refresh and one retry. A second
        # expiry is returned to the caller without another refresh loop.
        refreshed = self.refresh_task_token(task_id)
        return self._request_json(
            method,
            path,
            bearer=str(refreshed["taskToken"]),
            json_body=json_body,
            params=params,
        )

    def _request_json(
        self,
        method: str,
        path: str,
        *,
        bearer: str,
        json_body: Mapping[str, Any] | None = None,
        params: Mapping[str, Any] | None = None,
    ) -> dict[str, Any]:
        try:
            response = self._client.request(
                method,
                f"{self._base_url}{path}",
                headers={
                    "Accept": "application/json",
                    "Authorization": f"Bearer {bearer}",
                },
                json=dict(json_body) if json_body is not None else None,
                params=params,
            )
        except httpx.RequestError as error:
            raise MorphApiError(
                0,
                "MORPH_TRANSPORT_ERROR",
                "Morph API request failed",
                {"exceptionType": type(error).__name__},
            ) from None

        if response.is_error:
            raise self._api_error(response)
        try:
            payload = response.json()
        except ValueError:
            raise MorphApiError(
                502,
                "MORPH_INVALID_RESPONSE",
                "Morph API returned a non-JSON response",
            ) from None
        if not isinstance(payload, dict):
            raise MorphApiError(
                502,
                "MORPH_INVALID_RESPONSE",
                "Morph API returned an invalid JSON response",
            )
        return payload

    def _api_error(self, response: httpx.Response) -> MorphApiError:
        code = "MORPH_API_ERROR"
        message = f"Morph API returned HTTP {response.status_code}"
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
        return MorphApiError(
            response.status_code,
            code,
            self._redact(message),
            self._redact(details),
        )

    def _remember_grant(
        self,
        payload: Mapping[str, Any],
        *,
        expected_task_id: str | None = None,
    ) -> dict[str, Any]:
        task_id = payload.get("taskId")
        task_token = payload.get("taskToken")
        expires_at = payload.get("expiresAt")
        if (
            not isinstance(task_id, str)
            or not task_id
            or not isinstance(task_token, str)
            or not task_token
            or not isinstance(expires_at, str)
            or not expires_at
        ):
            raise MorphApiError(
                502,
                "MORPH_INVALID_TASK_GRANT",
                "Morph API returned an invalid task grant",
            )
        if expected_task_id is not None and task_id != expected_task_id:
            raise MorphApiError(
                502,
                "MORPH_INVALID_TASK_GRANT",
                "Morph API returned a grant for another task",
            )
        self.remember_task_token(task_id, task_token)
        return dict(payload)

    def _require_bootstrap_token(self) -> str:
        if self._bootstrap_token is None:
            raise MorphApiError(
                0,
                "MORPH_BOOTSTRAP_TOKEN_REQUIRED",
                "A bootstrap token is required for this operation",
            )
        return self._bootstrap_token

    def _redact(self, value: Any) -> Any:
        secrets = [
            secret
            for secret in [self._bootstrap_token, *self._task_tokens.values()]
            if secret
        ]
        if isinstance(value, str):
            redacted = value
            for secret in sorted(set(secrets), key=len, reverse=True):
                redacted = redacted.replace(secret, "[REDACTED]")
            return redacted
        if isinstance(value, Mapping):
            return {str(key): self._redact(item) for key, item in value.items()}
        if isinstance(value, list):
            return [self._redact(item) for item in value]
        if isinstance(value, tuple):
            return tuple(self._redact(item) for item in value)
        return value

    @staticmethod
    def _validate_token(token: str | None, field: str) -> str | None:
        if token is None:
            return None
        if not isinstance(token, str) or not token or token != token.strip():
            raise ValueError(f"{field} must be a non-empty, trimmed string")
        return token

    @staticmethod
    def _require_identifier(value: str, field: str) -> str:
        if not isinstance(value, str) or not value.strip():
            raise ValueError(f"{field} must be a non-empty string")
        return value

    @classmethod
    def _encoded_identifier(cls, value: str, field: str) -> str:
        return quote(cls._require_identifier(value, field), safe="")


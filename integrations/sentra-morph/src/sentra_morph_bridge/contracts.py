from __future__ import annotations

from dataclasses import dataclass
from enum import Enum
from typing import Any, Protocol


class BridgeState(str, Enum):
    CREATING_MORPH_TASK = "creating_morph_task"
    INITIALIZING = "initializing"
    CREATING_SENTRA_RUN = "creating_sentra_run"
    SENTRA_RUNNING = "sentra_running"
    DECISION_PENDING = "decision_pending"
    AWAITING_MORPH = "awaiting_morph"
    AWAITING_APPROVAL = "awaiting_approval"
    COMPLETED = "completed"
    HANDOFF = "handoff"
    BLOCKED = "blocked"
    FAILED = "failed"


TERMINAL_BRIDGE_STATES = {
    BridgeState.COMPLETED,
    BridgeState.HANDOFF,
    BridgeState.BLOCKED,
    BridgeState.FAILED,
}


@dataclass(frozen=True)
class MorphTaskGrant:
    task_id: str
    task_token: str
    expires_at: str


class MorphAgentClient(Protocol):
    def create_task(self, request: dict[str, Any]) -> dict[str, Any]: ...

    def refresh_task_token(self, task_id: str) -> dict[str, Any]: ...

    def get_contract(self, task_id: str) -> dict[str, Any]: ...

    def list_capabilities(self, task_id: str) -> dict[str, Any]: ...

    def propose(self, task_id: str, decision: dict[str, Any]) -> dict[str, Any]: ...

    def list_events(
        self, task_id: str, cursor: str | None = None
    ) -> dict[str, Any]: ...

    def open_trusted_surface(self, task_id: str) -> dict[str, Any]: ...

    def get_receipt(self, task_id: str) -> dict[str, Any]: ...


class SentraClient(Protocol):
    def create_run(
        self,
        prompt: str,
        idempotency_key: str,
        agent_name: str = "general_minimal",
        task_id: str | None = None,
        thread_id: str | None = None,
        model: str | None = None,
    ) -> dict[str, Any]: ...

    def get_run(self, run_id: str) -> dict[str, Any]: ...

    def get_assistant_output(self, run_id: str) -> str: ...

    def stop_run(self, run_id: str, reason: str | None = None) -> dict[str, Any]: ...

from __future__ import annotations

import threading
from datetime import datetime, timezone
from typing import Any, Callable

from .binding_store import BindingStore, BindingStoreError, BridgeBinding
from .contracts import BridgeState, MorphAgentClient, SentraClient
from .decision_codec import (
    DecisionCodecError,
    build_authoritative_decision,
    build_sentra_prompt,
    parse_semantic_decision,
)


SENTRA_ACTIVE_STATUSES = {
    "submitted",
    "queued",
    "claimed",
    "setting_up",
    "planning",
    "running",
    "verifying",
    "repairing",
}
SENTRA_BLOCKED_STATUSES = {
    "blocked",
    "awaiting_approval",
    "pending_client_input",
    "interrupted",
    "expired",
}
ACTION_OBSERVATION_TYPES = {
    "read_result",
    "action_verified",
    "action_failed",
    "approval_rejected",
    "policy_denied",
}


class BridgeControllerError(RuntimeError):
    def __init__(
        self,
        code: str,
        message: str,
        *,
        retryable: bool = False,
        details: dict[str, Any] | None = None,
    ):
        super().__init__(message)
        self.code = code
        self.retryable = retryable
        self.details = details or {}


class BridgeController:
    """Durably coordinates short Sentra runs with Morph Agent decisions.

    The controller is deliberately single-flight per binding. Every external
    operation has a durable intent before it is sent, so retries reuse the same
    Morph decision or Sentra run idempotency key after a network ambiguity.
    """

    def __init__(
        self,
        *,
        store: BindingStore,
        morph: MorphAgentClient,
        sentra: SentraClient,
        sentra_agent_name: str = "general_minimal",
        sentra_model: str | None = None,
        now: Callable[[], datetime] | None = None,
    ):
        self.store = store
        self.morph = morph
        self.sentra = sentra
        self.sentra_agent_name = sentra_agent_name
        self.sentra_model = sentra_model
        self.now = now or (lambda: datetime.now(timezone.utc))
        self._locks_guard = threading.Lock()
        self._locks: dict[str, threading.RLock] = {}

    def start_task(
        self,
        *,
        creation_key: str,
        goal: str,
        capability_allowlist: list[str],
        input: dict[str, Any] | None = None,
        constraints: dict[str, Any] | None = None,
        budgets: dict[str, int] | None = None,
        output_schema: dict[str, Any] | None = None,
    ) -> BridgeBinding:
        request: dict[str, Any] = {
            "idempotencyKey": creation_key,
            "goal": goal,
            "capabilityAllowlist": capability_allowlist,
        }
        if input is not None:
            request["input"] = input
        if constraints is not None:
            request["constraints"] = constraints
        if budgets is not None:
            request["budgets"] = budgets
        if output_schema is not None:
            request["outputSchema"] = output_schema
        binding = self.store.create_or_get(creation_key, request)
        return self.tick(binding.binding_id)

    def tick(self, binding_id: str) -> BridgeBinding:
        with self._binding_lock(binding_id):
            try:
                binding = self.store.require(binding_id)
                if binding.terminal:
                    return binding
                self._enforce_deadline(binding)
                binding = self.store.require(binding_id)
                if binding.state == BridgeState.CREATING_MORPH_TASK:
                    binding = self._create_morph_task(binding)
                    return self._initialize(binding)
                if binding.state == BridgeState.INITIALIZING:
                    return self._initialize(binding)
                if binding.state == BridgeState.CREATING_SENTRA_RUN:
                    return self._create_sentra_run(binding)
                if binding.state == BridgeState.SENTRA_RUNNING:
                    binding = self._poll_sentra(binding)
                    if binding.state == BridgeState.DECISION_PENDING:
                        return self._submit_pending_decision(binding)
                    return binding
                if binding.state == BridgeState.DECISION_PENDING:
                    return self._submit_pending_decision(binding)
                if binding.state in {
                    BridgeState.AWAITING_MORPH,
                    BridgeState.AWAITING_APPROVAL,
                }:
                    return self._poll_morph(binding)
                return binding
            except BridgeControllerError as error:
                self._record_controller_error(binding_id, error)
                raise
            except (BindingStoreError, DecisionCodecError, KeyError, ValueError) as error:
                wrapped = BridgeControllerError(
                    "BridgeInvariantViolation",
                    str(error),
                    details={"errorType": type(error).__name__},
                )
                self._record_controller_error(binding_id, wrapped, terminal=True)
                raise wrapped from error
            except Exception as error:
                wrapped = self._external_error(error)
                self._record_controller_error(binding_id, wrapped)
                raise wrapped from error

    def snapshot(self, binding_id: str) -> dict[str, Any]:
        return self.store.require(binding_id).public_view()

    def observations(self, binding_id: str) -> list[dict[str, Any]]:
        self.store.require(binding_id)
        return self.store.list_observations(binding_id)

    def _create_morph_task(self, binding: BridgeBinding) -> BridgeBinding:
        grant = self.morph.create_task(binding.create_request)
        task_id = _required_string(grant, "taskId")
        return self.store.attach_morph_task(binding.binding_id, task_id)

    def _initialize(self, binding: BridgeBinding) -> BridgeBinding:
        if not binding.morph_task_id:
            raise BridgeControllerError(
                "MorphTaskBindingMissing", "Morph task id is missing during initialization"
            )
        contract = self.morph.get_contract(binding.morph_task_id)
        catalog = self.morph.list_capabilities(binding.morph_task_id)
        if contract.get("taskId") != binding.morph_task_id:
            raise BridgeControllerError(
                "MorphContractTaskMismatch", "Morph contract belongs to another task"
            )
        if catalog.get("taskId") != binding.morph_task_id:
            raise BridgeControllerError(
                "MorphCatalogTaskMismatch", "Morph catalog belongs to another task"
            )
        binding = self.store.save_contract_and_catalog(binding.binding_id, contract, catalog)
        return self._prepare_and_create_turn(binding)

    def _prepare_and_create_turn(self, binding: BridgeBinding) -> BridgeBinding:
        if not binding.contract or not binding.catalog:
            raise BridgeControllerError(
                "MorphPlanningContextMissing", "Contract and catalog must be loaded before Sentra"
            )
        prompt = build_sentra_prompt(
            binding.contract,
            binding.catalog,
            self.store.list_observations(binding.binding_id),
        )
        self.store.prepare_turn(binding.binding_id, prompt)
        return self._create_sentra_run(self.store.require(binding.binding_id))

    def _create_sentra_run(self, binding: BridgeBinding) -> BridgeBinding:
        turn = self.store.current_turn(binding.binding_id)
        if turn is None:
            raise BridgeControllerError(
                "SentraTurnMissing", "Durable Sentra turn is missing during run creation"
            )
        handle = self.sentra.create_run(
            turn.prompt,
            turn.idempotency_key,
            agent_name=self.sentra_agent_name,
            task_id=binding.sentra_task_id,
            thread_id=binding.sentra_thread_id,
            model=self.sentra_model,
        )
        return self.store.attach_sentra_run(binding.binding_id, handle)

    def _poll_sentra(self, binding: BridgeBinding) -> BridgeBinding:
        run_id = binding.current_sentra_run_id
        if not run_id:
            raise BridgeControllerError(
                "SentraRunBindingMissing", "Sentra-running binding has no run id"
            )
        run = self.sentra.get_run(run_id)
        status = _required_string(run, "status")
        if status in SENTRA_ACTIVE_STATUSES:
            return binding
        if status == "completed":
            output = self.sentra.get_assistant_output(run_id)
            if not binding.catalog or binding.contract_revision is None or not binding.contract_hash:
                raise BridgeControllerError(
                    "MorphDecisionAuthorityMissing",
                    "Cannot bind Sentra output without Morph contract authority",
                )
            semantic = parse_semantic_decision(output, binding.catalog)
            decision = build_authoritative_decision(
                semantic,
                decision_sequence=binding.next_decision_sequence,
                contract_revision=binding.contract_revision,
                contract_hash=binding.contract_hash,
                sentra_run_id=run_id,
            )
            return self.store.stage_decision(binding.binding_id, output, decision)
        if status in SENTRA_BLOCKED_STATUSES:
            self.store.set_state(binding.binding_id, BridgeState.BLOCKED)
            return self.store.record_error(
                binding.binding_id,
                code="SentraRunBlocked",
                message=f"Sentra run ended in non-resumable state {status}",
                terminal=False,
                details={"runId": run_id, "status": status, "error": run.get("error")},
            )
        if status in {"failed", "stopped"}:
            return self.store.record_error(
                binding.binding_id,
                code="SentraRunFailed" if status == "failed" else "SentraRunStopped",
                message=f"Sentra run ended with status {status}",
                terminal=True,
                details={"runId": run_id, "status": status, "error": run.get("error")},
            )
        raise BridgeControllerError(
            "SentraRunStatusUnknown", f"Sentra returned unsupported run status {status}"
        )

    def _submit_pending_decision(self, binding: BridgeBinding) -> BridgeBinding:
        if not binding.morph_task_id or not binding.pending_decision:
            raise BridgeControllerError(
                "MorphPendingDecisionMissing", "Decision-pending binding is incomplete"
            )
        proposal = self.morph.propose(binding.morph_task_id, binding.pending_decision)
        status = _required_string(proposal, "status")
        kind = _required_string(binding.pending_decision, "kind")
        if status == "waiting_for_approval":
            next_state = BridgeState.AWAITING_APPROVAL
        elif kind == "handoff_request" and status == "completed":
            next_state = BridgeState.HANDOFF
        elif status in {"completed", "rejected", "accepted", "executing"}:
            next_state = BridgeState.AWAITING_MORPH
        else:
            raise BridgeControllerError(
                "MorphProposalStatusUnsupported",
                f"Morph returned unsupported proposal status {status}",
            )
        binding = self.store.record_proposal(binding.binding_id, proposal, next_state)
        if binding.state == BridgeState.HANDOFF:
            return binding
        if kind == "completion_proposal" and status == "completed":
            return self._complete_from_receipt(binding)
        return self._poll_morph(binding)

    def _poll_morph(self, binding: BridgeBinding) -> BridgeBinding:
        if not binding.morph_task_id:
            raise BridgeControllerError(
                "MorphTaskBindingMissing", "Morph task id is missing during event polling"
            )
        cursor = binding.morph_event_cursor
        inserted: list[dict[str, Any]] = []
        for _ in range(100):
            page = self.morph.list_events(binding.morph_task_id, cursor)
            events = page.get("events")
            if not isinstance(events, list) or not all(isinstance(item, dict) for item in events):
                raise BridgeControllerError(
                    "MorphEventPageInvalid", "Morph event page does not contain an event array"
                )
            next_cursor = page.get("nextCursor")
            if next_cursor is not None and not isinstance(next_cursor, str):
                raise BridgeControllerError(
                    "MorphEventCursorInvalid", "Morph event cursor must be a string"
                )
            inserted.extend(self.store.append_events(binding.binding_id, events, next_cursor))
            if not events or next_cursor is None or next_cursor == cursor:
                break
            cursor = next_cursor
        else:
            raise BridgeControllerError(
                "MorphEventPaginationExceeded",
                "Morph event pagination exceeded the bridge safety limit",
            )

        binding = self.store.require(binding.binding_id)
        event_types = {event.get("type") for event in inserted}
        observation_types = {
            payload.get("type")
            for event in inserted
            if event.get("type") == "agent.observation"
            and isinstance((payload := event.get("payload")), dict)
        }

        if "agent.task_completed" in event_types or "task_completed" in observation_types:
            return self._complete_from_receipt(binding)
        if "agent.handoff_requested" in event_types:
            return self.store.set_state(binding.binding_id, BridgeState.HANDOFF)
        if "agent.task_stopped" in event_types:
            self.store.set_state(binding.binding_id, BridgeState.BLOCKED)
            return self.store.record_error(
                binding.binding_id,
                code="MorphTaskStopped",
                message="Morph stopped the Agent task before verified completion",
                terminal=False,
            )
        if observation_types.intersection(ACTION_OBSERVATION_TYPES):
            return self._prepare_and_create_turn(binding)
        if "agent.approval_required" in event_types or binding.state == BridgeState.AWAITING_APPROVAL:
            surface = self.morph.open_trusted_surface(binding.morph_task_id)
            url = _required_string(surface, "url")
            if not url.startswith("/") or "token=" in url.lower():
                raise BridgeControllerError(
                    "MorphTrustedSurfaceInvalid",
                    "Morph trusted surface must be a relative credential-free URL",
                )
            return self.store.set_state(
                binding.binding_id,
                BridgeState.AWAITING_APPROVAL,
                trusted_surface_url=url,
            )
        return binding

    def _complete_from_receipt(self, binding: BridgeBinding) -> BridgeBinding:
        if not binding.morph_task_id:
            raise BridgeControllerError(
                "MorphTaskBindingMissing", "Morph task id is missing while reading Receipt"
            )
        receipt = self.morph.get_receipt(binding.morph_task_id)
        if (
            receipt.get("outcomeStatus") != "verified"
            or not isinstance(receipt.get("receiptId"), str)
            or not receipt.get("receiptId")
            or not isinstance(receipt.get("integrity"), str)
            or not receipt.get("integrity")
        ):
            raise BridgeControllerError(
                "MorphReceiptUnverified",
                "Morph returned a terminal summary without a verified Receipt",
                details={"outcomeStatus": receipt.get("outcomeStatus")},
            )
        return self.store.mark_receipt(binding.binding_id, receipt)

    def _enforce_deadline(self, binding: BridgeBinding) -> None:
        contract = binding.contract
        if not contract:
            return
        budgets = contract.get("budgets")
        if not isinstance(budgets, dict):
            return
        max_duration_ms = budgets.get("maxDurationMs")
        if not isinstance(max_duration_ms, int) or isinstance(max_duration_ms, bool):
            return
        started = _parse_iso(binding.created_at)
        if (self.now() - started).total_seconds() * 1000 <= max_duration_ms:
            return
        if binding.current_sentra_run_id and binding.state in {
            BridgeState.CREATING_SENTRA_RUN,
            BridgeState.SENTRA_RUNNING,
        }:
            try:
                self.sentra.stop_run(binding.current_sentra_run_id, "morph_bridge_deadline")
            except Exception:
                pass
        self.store.set_state(binding.binding_id, BridgeState.BLOCKED)
        self.store.record_error(
            binding.binding_id,
            code="BridgeDeadlineExceeded",
            message="Bridge exceeded the Morph execution contract duration",
            terminal=False,
            details={"maxDurationMs": max_duration_ms},
        )

    def _binding_lock(self, binding_id: str) -> threading.RLock:
        with self._locks_guard:
            return self._locks.setdefault(binding_id, threading.RLock())

    def _record_controller_error(
        self, binding_id: str, error: BridgeControllerError, terminal: bool = False
    ) -> None:
        try:
            self.store.record_error(
                binding_id,
                code=error.code,
                message=str(error),
                terminal=terminal or not error.retryable,
                details=error.details,
            )
        except KeyError:
            pass

    def _external_error(self, error: Exception) -> BridgeControllerError:
        code = getattr(error, "code", type(error).__name__)
        status = getattr(error, "status", None)
        retryable = (
            bool(getattr(error, "retryable", False))
            or status == 0
            or str(code).endswith("_TRANSPORT_ERROR")
            or status in {408, 425, 429, 500, 502, 503, 504}
        )
        return BridgeControllerError(
            str(code),
            str(error),
            retryable=retryable,
            details={"status": status, "errorType": type(error).__name__},
        )


def _required_string(record: dict[str, Any], key: str) -> str:
    value = record.get(key)
    if not isinstance(value, str) or not value.strip() or value != value.strip():
        raise BridgeControllerError(
            "BridgeResponseInvalid", f"External response field {key} is invalid"
        )
    return value


def _parse_iso(value: str) -> datetime:
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)

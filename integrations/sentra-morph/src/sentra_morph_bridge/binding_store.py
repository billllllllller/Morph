from __future__ import annotations

import hashlib
import json
import sqlite3
import uuid
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

from .contracts import BridgeState, TERMINAL_BRIDGE_STATES


class BindingStoreError(RuntimeError):
    pass


class BindingConflictError(BindingStoreError):
    pass


@dataclass(frozen=True)
class BridgeBinding:
    binding_id: str
    creation_key: str
    creation_request_hash: str
    create_request: dict[str, Any]
    state: BridgeState
    morph_task_id: str | None
    contract_id: str | None
    contract_revision: int | None
    contract_hash: str | None
    contract: dict[str, Any] | None
    catalog: dict[str, Any] | None
    next_decision_sequence: int
    morph_event_cursor: str | None
    sentra_task_id: str | None
    sentra_thread_id: str | None
    current_sentra_run_id: str | None
    current_turn: int
    pending_decision: dict[str, Any] | None
    pending_decision_hash: str | None
    last_proposal: dict[str, Any] | None
    last_decision_kind: str | None
    last_decision_id: str | None
    trusted_surface_url: str | None
    receipt: dict[str, Any] | None
    last_error: dict[str, Any] | None
    created_at: str
    updated_at: str

    @property
    def terminal(self) -> bool:
        return self.state in TERMINAL_BRIDGE_STATES

    def public_view(self) -> dict[str, Any]:
        """Return a token-free API projection of the durable bridge state."""

        return {
            "bindingId": self.binding_id,
            "state": self.state.value,
            "morphTaskId": self.morph_task_id,
            "contractId": self.contract_id,
            "contractRevision": self.contract_revision,
            "contractHash": self.contract_hash,
            "nextDecisionSequence": self.next_decision_sequence,
            "eventCursor": self.morph_event_cursor,
            "sentraTaskId": self.sentra_task_id,
            "sentraThreadId": self.sentra_thread_id,
            "currentSentraRunId": self.current_sentra_run_id,
            "currentTurn": self.current_turn,
            "lastProposal": self.last_proposal,
            "trustedSurfaceUrl": self.trusted_surface_url,
            "receipt": self.receipt,
            "lastError": self.last_error,
            "createdAt": self.created_at,
            "updatedAt": self.updated_at,
        }


@dataclass(frozen=True)
class BridgeTurn:
    binding_id: str
    ordinal: int
    idempotency_key: str
    prompt: str
    prompt_hash: str
    sentra_run_id: str | None
    status: str
    assistant_output: str | None
    created_at: str
    updated_at: str


class BindingStore:
    """Separate durable state for the Sentra/Morph coordination protocol.

    Raw bootstrap and task tokens are deliberately absent from this schema.
    A restarted bridge recovers a task grant from Morph using the persisted
    task id and its process-level bootstrap credential.
    """

    def __init__(self, path: str | Path):
        self.path = str(path)
        if self.path != ":memory:":
            Path(self.path).parent.mkdir(parents=True, exist_ok=True)
        self._memory_connection: sqlite3.Connection | None = None
        if self.path == ":memory:":
            self._memory_connection = self._new_connection()
        self._initialize()

    def close(self) -> None:
        if self._memory_connection is not None:
            self._memory_connection.close()
            self._memory_connection = None

    def create_or_get(
        self, creation_key: str, create_request: dict[str, Any]
    ) -> BridgeBinding:
        _require_idempotency_key(creation_key)
        request_json = _canonical_json(create_request)
        request_hash = _sha256(request_json)
        now = _now()
        with self._transaction() as connection:
            row = connection.execute(
                "SELECT * FROM morph_task_bindings WHERE creation_key = ?", (creation_key,)
            ).fetchone()
            if row is not None:
                binding = self._binding(row)
                if binding.creation_request_hash != request_hash:
                    raise BindingConflictError(
                        "Bridge creation key is already bound to a different task request"
                    )
                return binding
            binding_id = f"bridge_{uuid.uuid4().hex}"
            connection.execute(
                """
                INSERT INTO morph_task_bindings(
                  binding_id, creation_key, creation_request_hash, create_request_json,
                  state, next_decision_sequence, current_turn, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, 1, 0, ?, ?)
                """,
                (
                    binding_id,
                    creation_key,
                    request_hash,
                    request_json,
                    BridgeState.CREATING_MORPH_TASK.value,
                    now,
                    now,
                ),
            )
            return self._require_with_connection(connection, binding_id)

    def get(self, binding_id: str) -> BridgeBinding | None:
        with self._connection() as connection:
            row = connection.execute(
                "SELECT * FROM morph_task_bindings WHERE binding_id = ?", (binding_id,)
            ).fetchone()
            return self._binding(row) if row is not None else None

    def require(self, binding_id: str) -> BridgeBinding:
        binding = self.get(binding_id)
        if binding is None:
            raise KeyError(f"Bridge binding {binding_id} was not found")
        return binding

    def list_active(self) -> list[BridgeBinding]:
        terminal = tuple(state.value for state in TERMINAL_BRIDGE_STATES)
        placeholders = ",".join("?" for _ in terminal)
        with self._connection() as connection:
            rows = connection.execute(
                f"SELECT * FROM morph_task_bindings WHERE state NOT IN ({placeholders}) "
                "ORDER BY updated_at ASC",
                terminal,
            ).fetchall()
            return [self._binding(row) for row in rows]

    def attach_morph_task(self, binding_id: str, task_id: str) -> BridgeBinding:
        _require_non_empty(task_id, "task_id")
        return self._update(
            binding_id,
            "morph_task_id = ?, state = ?, last_error_json = NULL",
            (task_id, BridgeState.INITIALIZING.value),
        )

    def save_contract_and_catalog(
        self, binding_id: str, contract: dict[str, Any], catalog: dict[str, Any]
    ) -> BridgeBinding:
        contract_id = _required_string(contract, "id")
        revision = contract.get("revision")
        if not isinstance(revision, int) or isinstance(revision, bool) or revision <= 0:
            raise BindingStoreError("Morph contract revision is invalid")
        contract_hash = _required_string(contract, "contractHash")
        if catalog.get("contractId") != contract_id:
            raise BindingStoreError("Morph catalog contractId does not match the contract")
        if catalog.get("contractRevision") != revision:
            raise BindingStoreError("Morph catalog revision does not match the contract")
        if catalog.get("contractHash") != contract_hash:
            raise BindingStoreError("Morph catalog hash does not match the contract")
        return self._update(
            binding_id,
            "contract_id = ?, contract_revision = ?, contract_hash = ?, "
            "contract_json = ?, catalog_json = ?, state = ?, last_error_json = NULL",
            (
                contract_id,
                revision,
                contract_hash,
                _canonical_json(contract),
                _canonical_json(catalog),
                BridgeState.INITIALIZING.value,
            ),
        )

    def prepare_turn(self, binding_id: str, prompt: str) -> BridgeTurn:
        if not prompt or not prompt.strip():
            raise BindingStoreError("Sentra prompt must be non-empty")
        prompt_hash = _sha256(prompt)
        now = _now()
        with self._transaction() as connection:
            binding = self._require_with_connection(connection, binding_id)
            if binding.state == BridgeState.CREATING_SENTRA_RUN:
                existing = self._current_turn_with_connection(connection, binding)
                if existing is None:
                    raise BindingStoreError("Creating Sentra run state has no durable turn")
                if existing.prompt_hash != prompt_hash:
                    raise BindingConflictError("Prepared Sentra turn prompt changed during retry")
                return existing
            if binding.terminal:
                raise BindingStoreError("Cannot prepare a Sentra turn for a terminal binding")
            ordinal = binding.current_turn + 1
            idempotency_key = _sentra_idempotency_key(binding.morph_task_id, ordinal)
            connection.execute(
                """
                INSERT INTO sentra_bridge_turns(
                  binding_id, ordinal, idempotency_key, prompt, prompt_hash,
                  status, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, 'creating', ?, ?)
                """,
                (binding_id, ordinal, idempotency_key, prompt, prompt_hash, now, now),
            )
            connection.execute(
                """
                UPDATE morph_task_bindings
                SET current_turn = ?, current_sentra_run_id = NULL, state = ?,
                    trusted_surface_url = NULL, updated_at = ?
                WHERE binding_id = ?
                """,
                (ordinal, BridgeState.CREATING_SENTRA_RUN.value, now, binding_id),
            )
            turn = self._turn_with_connection(connection, binding_id, ordinal)
            if turn is None:  # pragma: no cover - guarded by the insert above
                raise BindingStoreError("Prepared Sentra turn was not persisted")
            return turn

    def current_turn(self, binding_id: str) -> BridgeTurn | None:
        with self._connection() as connection:
            binding = self._require_with_connection(connection, binding_id)
            return self._current_turn_with_connection(connection, binding)

    def attach_sentra_run(self, binding_id: str, handle: dict[str, Any]) -> BridgeBinding:
        run_id = _required_string(handle, "run_id")
        task_id = _required_string(handle, "task_id")
        thread_id = _required_string(handle, "thread_id")
        now = _now()
        with self._transaction() as connection:
            binding = self._require_with_connection(connection, binding_id)
            turn = self._current_turn_with_connection(connection, binding)
            if turn is None:
                raise BindingStoreError("Sentra run cannot be attached without a prepared turn")
            if turn.sentra_run_id and turn.sentra_run_id != run_id:
                raise BindingConflictError("Sentra idempotency replay returned another run id")
            if binding.sentra_task_id and binding.sentra_task_id != task_id:
                raise BindingConflictError("Sentra task id changed across bridge turns")
            if binding.sentra_thread_id and binding.sentra_thread_id != thread_id:
                raise BindingConflictError("Sentra thread id changed across bridge turns")
            connection.execute(
                """
                UPDATE sentra_bridge_turns
                SET sentra_run_id = ?, status = 'running', updated_at = ?
                WHERE binding_id = ? AND ordinal = ?
                """,
                (run_id, now, binding_id, turn.ordinal),
            )
            connection.execute(
                """
                UPDATE morph_task_bindings
                SET sentra_task_id = ?, sentra_thread_id = ?, current_sentra_run_id = ?,
                    state = ?, last_error_json = NULL, updated_at = ?
                WHERE binding_id = ?
                """,
                (
                    task_id,
                    thread_id,
                    run_id,
                    BridgeState.SENTRA_RUNNING.value,
                    now,
                    binding_id,
                ),
            )
            return self._require_with_connection(connection, binding_id)

    def stage_decision(
        self, binding_id: str, assistant_output: str, decision: dict[str, Any]
    ) -> BridgeBinding:
        decision_json = _canonical_json(decision)
        decision_hash = _sha256(decision_json)
        now = _now()
        with self._transaction() as connection:
            binding = self._require_with_connection(connection, binding_id)
            if decision.get("decisionSequence") != binding.next_decision_sequence:
                raise BindingConflictError("Decision sequence does not match durable bridge state")
            if decision.get("contractRevision") != binding.contract_revision:
                raise BindingConflictError("Decision revision does not match durable contract")
            if decision.get("contractHash") != binding.contract_hash:
                raise BindingConflictError("Decision hash does not match durable contract")
            turn = self._current_turn_with_connection(connection, binding)
            if turn is None:
                raise BindingStoreError("Decision cannot be staged without a Sentra turn")
            if binding.pending_decision is not None:
                if binding.pending_decision_hash != decision_hash:
                    raise BindingConflictError("Pending Morph decision changed during retry")
                return binding
            connection.execute(
                """
                UPDATE sentra_bridge_turns
                SET assistant_output = ?, status = 'decision_staged', updated_at = ?
                WHERE binding_id = ? AND ordinal = ?
                """,
                (assistant_output, now, binding_id, turn.ordinal),
            )
            connection.execute(
                """
                UPDATE morph_task_bindings
                SET pending_decision_json = ?, pending_decision_hash = ?,
                    last_decision_kind = ?, state = ?, updated_at = ?
                WHERE binding_id = ?
                """,
                (
                    decision_json,
                    decision_hash,
                    decision.get("kind"),
                    BridgeState.DECISION_PENDING.value,
                    now,
                    binding_id,
                ),
            )
            return self._require_with_connection(connection, binding_id)

    def record_proposal(
        self, binding_id: str, proposal: dict[str, Any], next_state: BridgeState
    ) -> BridgeBinding:
        decision_id = _required_string(proposal, "decisionId")
        status = _required_string(proposal, "status")
        now = _now()
        with self._transaction() as connection:
            binding = self._require_with_connection(connection, binding_id)
            if binding.pending_decision is None:
                if binding.last_decision_id == decision_id:
                    return binding
                raise BindingStoreError("Morph proposal result has no staged decision")
            turn = self._current_turn_with_connection(connection, binding)
            if turn is None:
                raise BindingStoreError("Morph proposal result has no Sentra turn")
            connection.execute(
                """
                UPDATE sentra_bridge_turns
                SET status = 'submitted', updated_at = ?
                WHERE binding_id = ? AND ordinal = ?
                """,
                (now, binding_id, turn.ordinal),
            )
            connection.execute(
                """
                UPDATE morph_task_bindings
                SET next_decision_sequence = next_decision_sequence + 1,
                    pending_decision_json = NULL, pending_decision_hash = NULL,
                    last_proposal_json = ?, last_decision_id = ?, state = ?,
                    last_error_json = NULL, updated_at = ?
                WHERE binding_id = ?
                """,
                (
                    _canonical_json(proposal),
                    decision_id,
                    next_state.value,
                    now,
                    binding_id,
                ),
            )
            updated = self._require_with_connection(connection, binding_id)
            if status not in {
                "accepted",
                "rejected",
                "waiting_for_approval",
                "waiting_for_input",
                "waiting_for_connection",
                "executing",
                "completed",
            }:
                raise BindingStoreError("Morph proposal returned an unknown checkpoint status")
            return updated

    def append_events(
        self,
        binding_id: str,
        events: Iterable[dict[str, Any]],
        next_cursor: str | None,
    ) -> list[dict[str, Any]]:
        now = _now()
        inserted: list[dict[str, Any]] = []
        with self._transaction() as connection:
            self._require_with_connection(connection, binding_id)
            for event in events:
                cursor = _required_string(event, "cursor")
                sequence = event.get("sequence")
                if not isinstance(sequence, int) or isinstance(sequence, bool) or sequence <= 0:
                    raise BindingStoreError("Morph event sequence is invalid")
                event_type = _required_string(event, "type")
                result = connection.execute(
                    """
                    INSERT OR IGNORE INTO sentra_bridge_events(
                      binding_id, cursor, sequence, event_type, event_json, created_at
                    ) VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (
                        binding_id,
                        cursor,
                        sequence,
                        event_type,
                        _canonical_json(event),
                        now,
                    ),
                )
                if result.rowcount > 0:
                    inserted.append(event)
            if next_cursor is not None:
                _require_non_empty(next_cursor, "next_cursor")
                connection.execute(
                    """
                    UPDATE morph_task_bindings
                    SET morph_event_cursor = ?, updated_at = ? WHERE binding_id = ?
                    """,
                    (next_cursor, now, binding_id),
                )
        return inserted

    def list_events(self, binding_id: str) -> list[dict[str, Any]]:
        with self._connection() as connection:
            rows = connection.execute(
                """
                SELECT event_json FROM sentra_bridge_events
                WHERE binding_id = ? ORDER BY sequence ASC
                """,
                (binding_id,),
            ).fetchall()
            return [_load_json(row["event_json"]) for row in rows]

    def list_observations(self, binding_id: str) -> list[dict[str, Any]]:
        return [
            event["payload"]
            for event in self.list_events(binding_id)
            if event.get("type") == "agent.observation"
            and isinstance(event.get("payload"), dict)
        ]

    def set_state(
        self,
        binding_id: str,
        state: BridgeState,
        *,
        trusted_surface_url: str | None = None,
    ) -> BridgeBinding:
        if trusted_surface_url is None:
            return self._update(binding_id, "state = ?", (state.value,))
        if "?" not in trusted_surface_url and not trusted_surface_url.startswith("/"):
            raise BindingStoreError("Trusted surface URL must be a relative trusted-host path")
        return self._update(
            binding_id,
            "state = ?, trusted_surface_url = ?",
            (state.value, trusted_surface_url),
        )

    def mark_receipt(self, binding_id: str, receipt: dict[str, Any]) -> BridgeBinding:
        if receipt.get("outcomeStatus") != "verified":
            raise BindingStoreError("Only a verified Morph Receipt can complete the bridge task")
        _required_string(receipt, "receiptId")
        _required_string(receipt, "integrity")
        return self._update(
            binding_id,
            "receipt_json = ?, state = ?, last_error_json = NULL",
            (_canonical_json(receipt), BridgeState.COMPLETED.value),
        )

    def record_error(
        self,
        binding_id: str,
        *,
        code: str,
        message: str,
        terminal: bool,
        details: dict[str, Any] | None = None,
    ) -> BridgeBinding:
        error = {"code": code, "message": message, "details": details or {}}
        if terminal:
            return self._update(
                binding_id,
                "last_error_json = ?, state = ?",
                (_canonical_json(error), BridgeState.FAILED.value),
            )
        return self._update(binding_id, "last_error_json = ?", (_canonical_json(error),))

    def _initialize(self) -> None:
        with self._connection() as connection:
            connection.executescript(
                """
                CREATE TABLE IF NOT EXISTS morph_task_bindings (
                  binding_id TEXT PRIMARY KEY,
                  creation_key TEXT NOT NULL UNIQUE,
                  creation_request_hash TEXT NOT NULL,
                  create_request_json TEXT NOT NULL,
                  state TEXT NOT NULL,
                  morph_task_id TEXT UNIQUE,
                  contract_id TEXT,
                  contract_revision INTEGER,
                  contract_hash TEXT,
                  contract_json TEXT,
                  catalog_json TEXT,
                  next_decision_sequence INTEGER NOT NULL DEFAULT 1,
                  morph_event_cursor TEXT,
                  sentra_task_id TEXT,
                  sentra_thread_id TEXT,
                  current_sentra_run_id TEXT,
                  current_turn INTEGER NOT NULL DEFAULT 0,
                  pending_decision_json TEXT,
                  pending_decision_hash TEXT,
                  last_proposal_json TEXT,
                  last_decision_kind TEXT,
                  last_decision_id TEXT,
                  trusted_surface_url TEXT,
                  receipt_json TEXT,
                  last_error_json TEXT,
                  created_at TEXT NOT NULL,
                  updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS sentra_bridge_turns (
                  binding_id TEXT NOT NULL,
                  ordinal INTEGER NOT NULL,
                  idempotency_key TEXT NOT NULL,
                  prompt TEXT NOT NULL,
                  prompt_hash TEXT NOT NULL,
                  sentra_run_id TEXT UNIQUE,
                  status TEXT NOT NULL,
                  assistant_output TEXT,
                  created_at TEXT NOT NULL,
                  updated_at TEXT NOT NULL,
                  PRIMARY KEY(binding_id, ordinal),
                  FOREIGN KEY(binding_id) REFERENCES morph_task_bindings(binding_id)
                    ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS sentra_bridge_events (
                  binding_id TEXT NOT NULL,
                  cursor TEXT NOT NULL,
                  sequence INTEGER NOT NULL,
                  event_type TEXT NOT NULL,
                  event_json TEXT NOT NULL,
                  created_at TEXT NOT NULL,
                  PRIMARY KEY(binding_id, cursor),
                  UNIQUE(binding_id, sequence),
                  FOREIGN KEY(binding_id) REFERENCES morph_task_bindings(binding_id)
                    ON DELETE CASCADE
                );
                """
            )

    def _new_connection(self) -> sqlite3.Connection:
        connection = sqlite3.connect(self.path, timeout=10, isolation_level=None)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys=ON")
        if self.path != ":memory:":
            connection.execute("PRAGMA journal_mode=WAL")
        return connection

    def _connection(self):
        return _ConnectionContext(self)

    def _transaction(self):
        return _TransactionContext(self)

    def _acquire_connection(self) -> tuple[sqlite3.Connection, bool]:
        if self._memory_connection is not None:
            return self._memory_connection, False
        return self._new_connection(), True

    def _binding(self, row: sqlite3.Row) -> BridgeBinding:
        return BridgeBinding(
            binding_id=row["binding_id"],
            creation_key=row["creation_key"],
            creation_request_hash=row["creation_request_hash"],
            create_request=_load_json(row["create_request_json"]),
            state=BridgeState(row["state"]),
            morph_task_id=row["morph_task_id"],
            contract_id=row["contract_id"],
            contract_revision=row["contract_revision"],
            contract_hash=row["contract_hash"],
            contract=_load_optional_json(row["contract_json"]),
            catalog=_load_optional_json(row["catalog_json"]),
            next_decision_sequence=row["next_decision_sequence"],
            morph_event_cursor=row["morph_event_cursor"],
            sentra_task_id=row["sentra_task_id"],
            sentra_thread_id=row["sentra_thread_id"],
            current_sentra_run_id=row["current_sentra_run_id"],
            current_turn=row["current_turn"],
            pending_decision=_load_optional_json(row["pending_decision_json"]),
            pending_decision_hash=row["pending_decision_hash"],
            last_proposal=_load_optional_json(row["last_proposal_json"]),
            last_decision_kind=row["last_decision_kind"],
            last_decision_id=row["last_decision_id"],
            trusted_surface_url=row["trusted_surface_url"],
            receipt=_load_optional_json(row["receipt_json"]),
            last_error=_load_optional_json(row["last_error_json"]),
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )

    def _turn(self, row: sqlite3.Row) -> BridgeTurn:
        return BridgeTurn(
            binding_id=row["binding_id"],
            ordinal=row["ordinal"],
            idempotency_key=row["idempotency_key"],
            prompt=row["prompt"],
            prompt_hash=row["prompt_hash"],
            sentra_run_id=row["sentra_run_id"],
            status=row["status"],
            assistant_output=row["assistant_output"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
        )

    def _require_with_connection(
        self, connection: sqlite3.Connection, binding_id: str
    ) -> BridgeBinding:
        row = connection.execute(
            "SELECT * FROM morph_task_bindings WHERE binding_id = ?", (binding_id,)
        ).fetchone()
        if row is None:
            raise KeyError(f"Bridge binding {binding_id} was not found")
        return self._binding(row)

    def _turn_with_connection(
        self, connection: sqlite3.Connection, binding_id: str, ordinal: int
    ) -> BridgeTurn | None:
        row = connection.execute(
            "SELECT * FROM sentra_bridge_turns WHERE binding_id = ? AND ordinal = ?",
            (binding_id, ordinal),
        ).fetchone()
        return self._turn(row) if row is not None else None

    def _current_turn_with_connection(
        self, connection: sqlite3.Connection, binding: BridgeBinding
    ) -> BridgeTurn | None:
        if binding.current_turn <= 0:
            return None
        return self._turn_with_connection(connection, binding.binding_id, binding.current_turn)

    def _update(self, binding_id: str, assignment: str, values: tuple[Any, ...]) -> BridgeBinding:
        now = _now()
        with self._transaction() as connection:
            self._require_with_connection(connection, binding_id)
            connection.execute(
                f"UPDATE morph_task_bindings SET {assignment}, updated_at = ? WHERE binding_id = ?",
                (*values, now, binding_id),
            )
            return self._require_with_connection(connection, binding_id)


class _ConnectionContext:
    def __init__(self, store: BindingStore):
        self.store = store
        self.connection: sqlite3.Connection | None = None
        self.owned = False

    def __enter__(self) -> sqlite3.Connection:
        self.connection, self.owned = self.store._acquire_connection()
        return self.connection

    def __exit__(self, exc_type, exc, traceback) -> None:
        if self.owned and self.connection is not None:
            self.connection.close()


class _TransactionContext(_ConnectionContext):
    def __enter__(self) -> sqlite3.Connection:
        connection = super().__enter__()
        connection.execute("BEGIN IMMEDIATE")
        return connection

    def __exit__(self, exc_type, exc, traceback) -> None:
        assert self.connection is not None
        try:
            self.connection.execute("COMMIT" if exc_type is None else "ROLLBACK")
        finally:
            super().__exit__(exc_type, exc, traceback)


def _canonical_json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _load_json(value: str) -> dict[str, Any]:
    loaded = json.loads(value)
    if not isinstance(loaded, dict):
        raise BindingStoreError("Stored bridge JSON is not an object")
    return loaded


def _load_optional_json(value: str | None) -> dict[str, Any] | None:
    return _load_json(value) if value is not None else None


def _sha256(value: str) -> str:
    return f"sha256:{hashlib.sha256(value.encode('utf-8')).hexdigest()}"


def _now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _required_string(record: dict[str, Any], key: str) -> str:
    value = record.get(key)
    _require_non_empty(value, key)
    return value


def _require_non_empty(value: Any, field: str) -> None:
    if not isinstance(value, str) or not value.strip() or value != value.strip():
        raise BindingStoreError(f"{field} must be a non-empty trimmed string")


def _require_idempotency_key(value: str) -> None:
    _require_non_empty(value, "creation_key")
    if len(value) > 128:
        raise BindingStoreError("creation_key must be at most 128 characters")


def _sentra_idempotency_key(morph_task_id: str | None, ordinal: int) -> str:
    if not morph_task_id:
        raise BindingStoreError("Morph task must exist before preparing a Sentra turn")
    key = f"morph:{morph_task_id}:turn:{ordinal}"
    if len(key) > 128:
        key = f"morph:{hashlib.sha256(morph_task_id.encode()).hexdigest()}:turn:{ordinal}"
    return key

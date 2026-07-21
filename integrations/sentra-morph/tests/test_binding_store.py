from __future__ import annotations

from pathlib import Path

import pytest

from sentra_morph_bridge.binding_store import BindingConflictError, BindingStore
from sentra_morph_bridge.contracts import BridgeState


def test_binding_and_turn_intents_are_idempotent(tmp_path: Path) -> None:
    store = BindingStore(tmp_path / "bridge.db")
    request = {
        "idempotencyKey": "trip-1",
        "goal": "Plan the trip",
        "capabilityAllowlist": ["calendar.list@1.0.0"],
    }

    created = store.create_or_get("trip-1", request)
    replayed = store.create_or_get("trip-1", request)
    assert replayed.binding_id == created.binding_id

    with pytest.raises(BindingConflictError):
        store.create_or_get("trip-1", {**request, "goal": "Changed goal"})

    attached = store.attach_morph_task(created.binding_id, "task_morph")
    assert attached.state == BridgeState.INITIALIZING
    store.save_contract_and_catalog(
        created.binding_id,
        {
            "id": "contract_1",
            "taskId": "task_morph",
            "revision": 1,
            "contractHash": "sha256:" + "a" * 64,
        },
        {
            "taskId": "task_morph",
            "contractId": "contract_1",
            "contractRevision": 1,
            "contractHash": "sha256:" + "a" * 64,
            "capabilities": [],
        },
    )
    first = store.prepare_turn(created.binding_id, "prompt")
    same = store.prepare_turn(created.binding_id, "prompt")
    assert same == first
    assert first.idempotency_key == "morph:task_morph:turn:1"

    with pytest.raises(BindingConflictError):
        store.prepare_turn(created.binding_id, "changed prompt")


def test_store_schema_never_persists_task_tokens(tmp_path: Path) -> None:
    database = tmp_path / "bridge.db"
    store = BindingStore(database)
    binding = store.create_or_get(
        "safe-task",
        {
            "idempotencyKey": "safe-task",
            "goal": "Safe task",
            "capabilityAllowlist": ["calendar.list@1.0.0"],
        },
    )
    store.attach_morph_task(binding.binding_id, "task_1")
    store.close()

    raw = database.read_bytes()
    assert b"raw-task-token-secret" not in raw
    assert b"bootstrap-token-secret" not in raw


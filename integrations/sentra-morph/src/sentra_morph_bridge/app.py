from __future__ import annotations

import asyncio
import hmac
import os
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any, AsyncIterator, Dict, Optional

from fastapi import Depends, FastAPI, Header, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from .binding_store import BindingStore
from .controller import BridgeController, BridgeControllerError
from .morph_client import HttpMorphAgentClient
from .sentra_client import HttpSentraClient


class CreateBridgeTaskRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)

    idempotency_key: str = Field(alias="idempotencyKey", min_length=1, max_length=128)
    goal: str = Field(min_length=1, max_length=1_000)
    capability_allowlist: list[str] = Field(alias="capabilityAllowlist", min_length=1, max_length=16)
    input: Optional[Dict[str, Any]] = None
    constraints: Optional[Dict[str, Any]] = None
    budgets: Optional[Dict[str, int]] = None
    output_schema: Optional[Dict[str, Any]] = Field(default=None, alias="outputSchema")


class BridgeSettings(BaseModel):
    morph_base_url: str
    morph_bootstrap_token: str
    sentra_base_url: str
    sentra_api_key: str
    bridge_api_token: str
    database_path: str
    sentra_agent_name: str = "general_minimal"
    sentra_model: Optional[str] = None
    auto_drive: bool = True
    poll_interval_seconds: float = 1.0

    @classmethod
    def from_environment(cls) -> "BridgeSettings":
        return cls(
            morph_base_url=os.getenv(
                "MORPH_AGENT_BASE_URL", "http://127.0.0.1:8787/api/v1"
            ),
            morph_bootstrap_token=_required_env("MORPH_AGENT_BOOTSTRAP_TOKEN"),
            sentra_base_url=os.getenv("SENTRA_BASE_URL", "http://127.0.0.1:8088"),
            sentra_api_key=_required_env("SENTRA_API_KEY"),
            bridge_api_token=_required_env("SENTRA_MORPH_BRIDGE_TOKEN"),
            database_path=os.getenv(
                "SENTRA_MORPH_DB_PATH", str(Path(".morph/sentra-morph-bridge.db"))
            ),
            sentra_agent_name=os.getenv("SENTRA_AGENT_NAME", "general_minimal"),
            sentra_model=os.getenv("SENTRA_MODEL") or None,
            auto_drive=_env_bool("SENTRA_MORPH_AUTO_DRIVE", True),
            poll_interval_seconds=float(os.getenv("SENTRA_MORPH_POLL_SECONDS", "1")),
        )


def build_controller(settings: BridgeSettings) -> BridgeController:
    return BridgeController(
        store=BindingStore(settings.database_path),
        morph=HttpMorphAgentClient(
            base_url=settings.morph_base_url,
            bootstrap_token=settings.morph_bootstrap_token,
        ),
        sentra=HttpSentraClient(
            base_url=settings.sentra_base_url,
            api_key=settings.sentra_api_key,
        ),
        sentra_agent_name=settings.sentra_agent_name,
        sentra_model=settings.sentra_model,
    )


def create_app(
    *,
    controller: BridgeController | None = None,
    api_token: str | None = None,
    settings: BridgeSettings | None = None,
) -> FastAPI:
    resolved_settings = settings if controller is None else settings
    if controller is None:
        resolved_settings = resolved_settings or BridgeSettings.from_environment()
        controller = build_controller(resolved_settings)
    resolved_token = api_token or (resolved_settings.bridge_api_token if resolved_settings else None)
    if (
        not resolved_token
        or not resolved_token.strip()
        or resolved_token != resolved_token.strip()
        or len(resolved_token) < 24
    ):
        raise RuntimeError("A trimmed Sentra/Morph Bridge API token of at least 24 characters is required")
    poll_interval = resolved_settings.poll_interval_seconds if resolved_settings else 1.0
    auto_drive = resolved_settings.auto_drive if resolved_settings else False

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        stop = asyncio.Event()
        worker = (
            asyncio.create_task(_drive_loop(controller, stop, poll_interval))
            if auto_drive
            else None
        )
        try:
            yield
        finally:
            stop.set()
            if worker:
                await worker
            _close_if_supported(controller.morph)
            _close_if_supported(controller.sentra)
            controller.store.close()

    app = FastAPI(
        title="Sentra Morph Bridge",
        version="0.1.0",
        lifespan=lifespan,
    )

    def authorize(authorization: Optional[str] = Header(default=None)) -> None:
        prefix = "Bearer "
        if not authorization or not authorization.startswith(prefix):
            raise HTTPException(status_code=401, detail="Bridge Bearer credential required")
        presented = authorization[len(prefix) :]
        if not hmac.compare_digest(presented, resolved_token):
            raise HTTPException(status_code=401, detail="Bridge Bearer credential invalid")

    @app.get("/healthz")
    def health() -> dict[str, str]:
        return {"status": "ok", "service": "sentra-morph-bridge"}

    @app.post("/v1/tasks", status_code=202, dependencies=[Depends(authorize)])
    def start_task(request: CreateBridgeTaskRequest) -> dict[str, Any]:
        binding = controller.start_task(
            creation_key=request.idempotency_key,
            goal=request.goal,
            capability_allowlist=request.capability_allowlist,
            input=request.input,
            constraints=request.constraints,
            budgets=request.budgets,
            output_schema=request.output_schema,
        )
        return binding.public_view()

    @app.get("/v1/tasks/{binding_id}", dependencies=[Depends(authorize)])
    def get_task(binding_id: str) -> dict[str, Any]:
        return controller.snapshot(binding_id)

    @app.post("/v1/tasks/{binding_id}/tick", dependencies=[Depends(authorize)])
    def tick_task(binding_id: str) -> dict[str, Any]:
        return controller.tick(binding_id).public_view()

    @app.get("/v1/tasks/{binding_id}/observations", dependencies=[Depends(authorize)])
    def list_observations(binding_id: str) -> dict[str, Any]:
        return {"observations": controller.observations(binding_id)}

    @app.exception_handler(BridgeControllerError)
    async def bridge_error_handler(_request, error: BridgeControllerError):
        return JSONResponse(
            status_code=503 if error.retryable else 409,
            content={
                "error": {
                    "code": error.code,
                    "message": str(error),
                    "details": error.details,
                    "retryable": error.retryable,
                }
            },
        )

    @app.exception_handler(KeyError)
    async def not_found_handler(_request, error: KeyError):
        return JSONResponse(
            status_code=404,
            content={"error": {"code": "BridgeTaskNotFound", "message": str(error)}},
        )

    return app


async def _drive_loop(
    controller: BridgeController, stop: asyncio.Event, poll_interval_seconds: float
) -> None:
    while not stop.is_set():
        for binding in controller.store.list_active():
            try:
                await asyncio.to_thread(controller.tick, binding.binding_id)
            except BridgeControllerError:
                # Durable state retains the safe retry or terminal outcome.
                pass
        try:
            await asyncio.wait_for(stop.wait(), timeout=max(poll_interval_seconds, 0.1))
        except asyncio.TimeoutError:
            pass


def _required_env(name: str) -> str:
    value = os.getenv(name)
    if not value or not value.strip() or value != value.strip():
        raise RuntimeError(f"Environment variable {name} is required and must be trimmed")
    return value


def _env_bool(name: str, default: bool) -> bool:
    value = os.getenv(name)
    if value is None:
        return default
    normalized = value.strip().lower()
    if normalized in {"1", "true", "yes", "on"}:
        return True
    if normalized in {"0", "false", "no", "off"}:
        return False
    raise RuntimeError(f"Environment variable {name} must be a boolean")


def _close_if_supported(value: object) -> None:
    close = getattr(value, "close", None)
    if callable(close):
        close()

"""Local ForecastIQ backend. Start with: uv run uvicorn api:app"""
from contextlib import asynccontextmanager
import io
import hmac
import os
import time
from pathlib import Path
from typing import Annotated, Literal

import forecastbench  # Configure local caches before third-party imports.
from fastapi import FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from pydantic import BaseModel, ConfigDict, Field, ValidationError

from forecastbench import service as service_module
from forecastbench.service import Service, UnknownProduct
from forecastbench.outputs import OutputUnavailable
from forecastbench import llm
from forecastbench.metrics import Metrics

# Probes and scrapes arrive every few seconds; leave them out of the request metrics.
QUIET_PATHS = {"/metrics", "/healthz", "/ready"}
# The only paths reachable without the shared key: container probes call the container directly
# and carry no header. Both answer with a status only; /metrics, docs and every API route need the key.
PROBE_PATHS = {"/healthz", "/ready"}


class ColumnMapping(BaseModel):
    model_config = ConfigDict(extra="forbid")
    date: str = Field(min_length=1)
    sell_in: str = Field(min_length=1)
    sell_out: str | None = None
    soh: str | None = None
    product: str | None = None
    events: list[str] = Field(default_factory=list)


class RunRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    dataset_id: str
    model_set: Literal["fast", "full"] = "fast"
    models: list[str] | None = None
    horizon: int | None = Field(default=None, ge=1)
    min_train: int | None = Field(default=None, ge=1)
    step: int | None = Field(default=None, ge=1)
    rank_metric: Literal["wape", "mae", "rmse", "mape", "mase", "bias"] = "wape"
    as_of: str | None = Field(default=None, pattern=r"^(20[0-9]{2})-(0[1-9]|1[0-2])$",
                              description="Use only data dated on or before the end of this month (YYYY-MM)")


class WorkbookRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    frequency: Literal["monthly", "weekly"]
    brands: list[str] | None = None


class EventChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    event: str = Field(min_length=1)
    month: int = Field(ge=1, le=12)
    year: int | None = Field(default=None, ge=1900, le=2200)
    action: Literal["add", "remove"]


class ScenarioRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    month: int | None = Field(default=None, ge=1, le=12)
    target_cover_weeks: float | None = Field(default=None, gt=0)
    sell_out_shock_percent: float = Field(default=0, ge=-100)
    annual_total: float = Field(default=100000000, ge=0, le=1e12)
    product: str | None = None
    event_changes: list[EventChange] = Field(default_factory=list)


class ExportRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    annual_total: float = Field(default=100000000, ge=0, le=1e12)
    product: str | None = None
    commentary: str | None = Field(default=None, max_length=5000)
    scenario: ScenarioRequest | None = None
    price: float | None = Field(default=None, gt=0, le=1e9, description=(
        "Assumed price per unit. Adds a Revenue sheet labelled as using this assumed price."))


class CommentaryRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    product: str
    month: int | None = Field(default=None, ge=1, le=12)
    annual_total: float = Field(default=100000000, ge=0, le=1e12)
    regenerate: bool = False
    month_context: str | dict | None = Field(default=None, description=(
        "A YYYY-MM month, or the miss response for it. The engine recomputes the miss from this run; "
        "numbers sent by the client are not used."))


class SubmitRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    by: str | None = None


Month = Annotated[str, Field(pattern=r"^20[0-9]{2}-(0[1-9]|1[0-2])$")]


class OverrideRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", allow_inf_nan=False)
    product: str = Field(min_length=1)
    month: Month
    share: float | None = Field(default=None, ge=0, le=100)
    units: float | None = Field(default=None, ge=0)
    reason: str = Field(min_length=1)
    by: str | None = None


class NoteRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    product: str = Field(min_length=1)
    month: Month
    text: str = Field(min_length=1, max_length=5000)
    by: str | None = None


AnnualTotal = Annotated[float, Query(ge=0, le=1e12, allow_inf_nan=False)]


def create_app(storage_dir=None):
    root = Path(storage_dir or os.environ.get("FORECASTBENCH_API_DIR", forecastbench.ROOT / "results" / "api")).resolve()
    if not root.is_relative_to(forecastbench.ROOT):
        raise ValueError("API storage must remain inside forecast-bench")

    @asynccontextmanager
    async def lifespan(app):
        app.state.service = Service(root, metrics=app.state.metrics)
        yield
        await run_in_threadpool(app.state.service.close)

    app = FastAPI(title="ForecastIQ backend", version="0.3.0", lifespan=lifespan,
        description="Local CSV forecasting, backtests, stock-flow scenarios and Excel. "
        "CSV uploads use multipart/form-data with a JSON mapping field. Other inputs and outputs "
        "are JSON, except export.xlsx. Months are calendar months 1 to 12.")
    origins = os.environ.get("FORECASTBENCH_CORS_ORIGINS", "http://localhost:3000,http://127.0.0.1:3000").split(",")
    app.add_middleware(CORSMiddleware, allow_origins=origins, allow_methods=["GET", "POST", "DELETE"],
                       allow_headers=["Content-Type"], expose_headers=["Content-Disposition"])

    app.state.metrics = Metrics()

    # Shared-key gate. On Azure Container Apps "express" environments an app cannot be kept
    # private, so the engine has a public address and this key (known only to the web app) is
    # what keeps strangers out. Unset or empty means no check, so compose, kind and tests are
    # unchanged. Added before the metrics middleware so that rejected requests are still counted.
    @app.middleware("http")
    async def require_shared_key(request: Request, call_next):
        expected = os.environ.get("ENGINE_SHARED_KEY", "")
        if not expected or (request.method == "GET" and request.url.path in PROBE_PATHS):
            return await call_next(request)
        given = request.headers.get("x-engine-key", "")
        if hmac.compare_digest(given.encode(), expected.encode()):
            return await call_next(request)
        return JSONResponse(status_code=401, content={"detail": "Unauthorized"})

    @app.middleware("http")
    async def count_requests(request: Request, call_next):
        started = time.perf_counter()
        status = 500
        try:
            response = await call_next(request)
            status = response.status_code
            return response
        finally:
            route = request.scope.get("route")
            path = getattr(route, "path", None) or "unmatched"  # template, so ids do not multiply series
            if path not in QUIET_PATHS:
                app.state.metrics.observe_request(request.method, path, status, time.perf_counter() - started)

    @app.exception_handler(KeyError)
    async def missing(request, exc):
        return JSONResponse(status_code=404, content={"detail": "Dataset or run not found"})

    @app.exception_handler(OutputUnavailable)
    async def unavailable(request, exc):
        return JSONResponse(status_code=409, content={"detail": str(exc), "message": str(exc)})

    @app.exception_handler(ValueError)
    async def invalid(request, exc):
        return JSONResponse(status_code=422, content={"detail": str(exc)})

    @app.get("/health")
    def health():
        return {"status": "ok", "version": "0.3.0", "storage": str(root)}

    @app.get("/healthz")
    def healthz():
        """Liveness: the process answers. Does no work, so a busy forecast cannot fail it."""
        return {"status": "ok"}

    @app.get("/ready")
    def ready():
        """Readiness: the three workbooks are on disk, so a forecast can start."""
        missing = [name for name in service_module.WORKBOOKS if not (service_module.DATA_DIR / name).is_file()]
        if missing:
            return JSONResponse(status_code=503, content={"detail": f"Missing source workbooks: {', '.join(missing)}"})
        return {"status": "ready"}

    @app.get("/metrics", include_in_schema=False)
    def metrics():
        body, content_type = app.state.metrics.render()
        return Response(content=body, media_type=content_type)

    @app.get("/llm/status")
    def llm_status():
        llm.ensure_env()
        return {"providers": [{"provider": provider, "configured": llm.configured(provider)}
                              for provider in llm.PROVIDERS]}

    @app.post("/datasets", status_code=201)
    async def datasets(request: Request, files: Annotated[list[UploadFile], File()],
                       mapping: Annotated[str, Form(description="JSON object: date, sell_in, optional sell_out, soh, product, events")],
                       calendar: Annotated[UploadFile | None, File()] = None,
                       australian_calendar: Annotated[bool, Form()] = False):
        try:
            columns = ColumnMapping.model_validate_json(mapping).model_dump()
        except ValidationError:
            raise ValueError("mapping must be valid JSON with date, sell_in and optional column roles")
        contents = [await file.read() for file in files]
        scheduled = await calendar.read() if calendar else None
        return await run_in_threadpool(request.app.state.service.upload, contents, columns,
                                      scheduled, australian_calendar)

    # The route keeps the name the web app and its saved answers already use.
    @app.post("/datasets/lilly", status_code=201)
    async def workbook_dataset(request: Request, body: WorkbookRequest):
        return await run_in_threadpool(request.app.state.service.upload_workbooks, body.frequency, body.brands)

    @app.get("/datasets/{dataset_id}/observed")
    def observed(request: Request, dataset_id: str, product: str | None = None):
        try:
            return request.app.state.service.observed(dataset_id, product)
        except UnknownProduct as exc:
            raise HTTPException(404, f"Unknown product {product}") from exc

    @app.get("/datasets/{dataset_id}/customers")
    def customers(request: Request, dataset_id: str, product: str | None = None,
                  as_of: Annotated[str | None, Query(pattern=r"^20[0-9]{2}-(0[1-9]|1[0-2])$")] = None):
        try:
            return request.app.state.service.customers(dataset_id, product, as_of)
        except UnknownProduct as exc:
            raise HTTPException(404, f"Unknown product {product}") from exc

    @app.post("/runs", status_code=202, description=(
        "Returns 202 and a queued run. If a completed run already exists for the same dataset content, "
        "models, settings and as_of, returns 200 with that run and `reused: true` instead of recomputing."))
    def runs(request: Request, body: RunRequest, response: Response):
        started = request.app.state.service.start(body.model_dump())
        if started["reused"]:
            response.status_code = 200  # A finished run with the same content and settings, not queued work.
        return started

    @app.get("/runs/{run_id}")
    def status(request: Request, run_id: str):
        return request.app.state.service.status(run_id)

    @app.get("/runs/{run_id}/arrived")
    def arrived(request: Request, run_id: str, previous_run_id: str | None = None, product: str | None = None):
        try:
            return request.app.state.service.arrived(run_id, previous_run_id, product)
        except UnknownProduct as exc:
            raise HTTPException(404, f"Unknown product {product}") from exc

    @app.get("/runs/{run_id}/miss")
    def miss(request: Request, run_id: str, product: str, month: str | None = None):
        try:
            return request.app.state.service.miss(run_id, product, month)
        except UnknownProduct as exc:
            raise HTTPException(404, f"Unknown product {product}") from exc

    @app.post("/runs/{run_id}/submit")
    def submit(request: Request, run_id: str, body: SubmitRequest):
        return request.app.state.service.submit(run_id, body.by)

    @app.get("/submissions")
    def submissions(request: Request):
        return request.app.state.service.submissions()

    @app.get("/runs/{run_id}/changes")
    def changes(request: Request, run_id: str, against: str = "latest"):
        try:
            return request.app.state.service.changes(run_id, against)
        except KeyError as exc:
            raise HTTPException(404, f"Unknown run or submission {exc}") from exc

    @app.post("/overrides", status_code=201)
    def add_override(request: Request, body: OverrideRequest):
        return request.app.state.service.add_override(**body.model_dump())

    @app.get("/overrides")
    def overrides(request: Request, product: str | None = None):
        return request.app.state.service.overrides(product)

    @app.delete("/overrides/{override_id}")
    def delete_override(request: Request, override_id: str):
        try:
            return request.app.state.service.delete_override(override_id)
        except KeyError as exc:
            raise HTTPException(404, f"Unknown override {override_id}") from exc

    @app.post("/notes", status_code=201)
    def add_note(request: Request, body: NoteRequest):
        return request.app.state.service.add_note(**body.model_dump())

    @app.get("/notes")
    def notes(request: Request, product: str | None = None):
        return request.app.state.service.notes(product)

    def output(request, run_id):
        return request.app.state.service.outputs(run_id)

    @app.get("/runs/{run_id}/phasing")
    def phasing(request: Request, run_id: str, annual_total: AnnualTotal = 100000000,
                model: str = "best", product: str | None = None):
        if model != "best" and not forecastbench.known(model):
            raise ValueError(f"Unknown model {model!r}")
        return output(request, run_id).phasing(annual_total, model, product)

    @app.get("/runs/{run_id}/drivers")
    def drivers(request: Request, run_id: str, month: Annotated[int | None, Query(ge=1, le=12)] = None,
                product: str | None = None):
        return output(request, run_id).drivers(month, product)

    @app.post("/runs/{run_id}/scenario")
    def scenario(request: Request, run_id: str, body: ScenarioRequest):
        # Use the same queue as fits: persistent model pipes are serialized.
        service = request.app.state.service
        view = output(request, run_id)
        changes = body.model_dump(exclude={"annual_total", "product"})
        return service.executor.submit(view.scenario, changes, body.annual_total, body.product).result()

    @app.get("/runs/{run_id}/adjustments")
    def adjustments(request: Request, run_id: str,
                    month: Annotated[int | None, Query(ge=1, le=12)] = None, product: str | None = None,
                    off: str = ""):
        factors = tuple(f.strip() for f in off.split(",") if f.strip())
        return output(request, run_id).adjustments(month, product, factors)

    @app.get("/runs/{run_id}/headline")
    def headline(request: Request, run_id: str, product: str | None = None):
        return output(request, run_id).headline(product)

    @app.get("/runs/{run_id}/narrative")
    def narrative(request: Request, run_id: str, product: str | None = None):
        return output(request, run_id).narrative(product)

    @app.post("/runs/{run_id}/commentary")
    def commentary(request: Request, run_id: str, body: CommentaryRequest):
        return request.app.state.service.commentary(run_id, **body.model_dump())

    @app.get("/runs/{run_id}/export.xlsx")
    def export(request: Request, run_id: str, annual_total: AnnualTotal = 100000000,
               product: str | None = None):
        workbook = output(request, run_id).excel(annual_total, product)
        buffer = io.BytesIO()
        workbook.save(buffer)
        return Response(buffer.getvalue(), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        headers={"Content-Disposition": f'attachment; filename="forecast-{run_id}.xlsx"'})

    @app.post("/runs/{run_id}/export.xlsx")
    def export_with_edits(request: Request, run_id: str, body: ExportRequest):
        service = request.app.state.service
        view = output(request, run_id)
        scenario_result, scenario_changes = None, None
        if body.scenario is not None:
            scenario_changes = body.scenario.model_dump()
            changes = body.scenario.model_dump(exclude={"annual_total", "product"})
            scenario_result = service.executor.submit(
                view.scenario, changes, body.scenario.annual_total, body.scenario.product).result()
        workbook = view.excel(body.annual_total, body.product, commentary=body.commentary,
                              scenario_result=scenario_result, scenario_changes=scenario_changes, price=body.price)
        buffer = io.BytesIO()
        workbook.save(buffer)
        return Response(buffer.getvalue(), media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                        headers={"Content-Disposition": f'attachment; filename="forecast-{run_id}.xlsx"'})

    return app


app = create_app()

"""Health, readiness and Prometheus metrics, plus one end-to-end forecast on the invented workbooks."""
import importlib
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture
def client(tmp_path):
    with TestClient(importlib.import_module("api").create_app(tmp_path / "service")) as c:
        yield c


def sample(text, name, **labels):
    """Value of one Prometheus sample from the exposition text, or None when absent."""
    for line in text.splitlines():
        if line.startswith("#") or not line.startswith(name):
            continue
        head, _, value = line.rpartition(" ")
        metric, _, rest = head.partition("{")
        if metric != name:
            continue
        found = dict(pair.split("=", 1) for pair in rest.rstrip("}").split(",") if pair)
        if all(found.get(k) == f'"{v}"' for k, v in labels.items()):
            return float(value)
    return None


def test_liveness_is_cheap_and_ok(client):
    response = client.get("/healthz")
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_ready_when_workbooks_present(client):
    response = client.get("/ready")
    assert response.status_code == 200
    assert response.json()["status"] == "ready"


def test_not_ready_when_workbooks_missing(client, monkeypatch, tmp_path):
    from forecastbench import service
    monkeypatch.setattr(service, "DATA_DIR", tmp_path / "nothing-here")
    response = client.get("/ready")
    assert response.status_code == 503
    assert "orders.xlsx" in response.json()["detail"]


def test_metrics_endpoint_serves_prometheus_text(client):
    response = client.get("/metrics")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/plain")
    assert "# TYPE forecastiq_http_requests_total counter" in response.text
    assert "# TYPE forecastiq_forecast_duration_seconds histogram" in response.text


def test_request_count_and_latency_use_route_templates(client):
    client.get("/health")
    client.get("/health")
    client.get("/runs/does-not-exist")
    text = client.get("/metrics").text
    assert sample(text, "forecastiq_http_requests_total", method="GET", path="/health", status="200") == 2
    # Unknown ids must not create one series per id: the label is the route template.
    assert sample(text, "forecastiq_http_requests_total", method="GET", path="/runs/{run_id}", status="404") == 1
    assert sample(text, "forecastiq_http_request_duration_seconds_count", method="GET", path="/health") == 2
    assert sample(text, "forecastiq_http_request_duration_seconds_bucket", method="GET", path="/health", le="+Inf") == 2


@pytest.mark.parametrize("path", ["/metrics", "/healthz", "/ready"])
def test_probe_and_scrape_paths_are_not_counted(client, path):
    """Kubelet probes and Prometheus scrapes hit these every few seconds; counting them would bury real traffic."""
    client.get(path)
    text = client.get("/metrics").text
    assert sample(text, "forecastiq_http_requests_total", method="GET", path=path, status="200") is None


def start_workbook_run(client):
    created = client.post("/datasets/lilly", json={"frequency": "monthly", "brands": ["BRAND-A"]})
    assert created.status_code == 201, created.text
    started = client.post("/runs", json={"dataset_id": created.json()["id"], "model_set": "fast",
                                         "models": ["seasonal_naive", "rolling_mean", "flow"]})
    assert started.status_code == 202, started.text
    return started.json()["id"]


def wait_for(client, run_id):
    deadline = time.monotonic() + 180
    while time.monotonic() < deadline:
        status = client.get(f"/runs/{run_id}").json()
        if status["status"] not in {"queued", "running"}:
            return status
        time.sleep(0.1)
    pytest.fail("run did not finish")


def test_failed_run_is_counted_and_gauge_returns_to_zero(client, monkeypatch):
    import bench

    def boom(*args, **kwargs):
        raise RuntimeError("model blew up")

    monkeypatch.setattr(bench, "run", boom)
    status = wait_for(client, start_workbook_run(client))
    assert status["status"] == "failed"
    text = client.get("/metrics").text
    assert sample(text, "forecastiq_forecast_runs_total", status="failed") == 1
    assert sample(text, "forecastiq_forecast_duration_seconds_count") == 1
    assert sample(text, "forecastiq_runs_in_progress") == 0


def test_gauge_returns_to_zero_when_the_run_fails_before_the_forecast_starts(client, monkeypatch):
    """An error in the setup (here: writing the 'running' status) must not leave the gauge stuck at 1."""
    from forecastbench import service

    real = service.write_json

    def fail_on_running(path, payload):
        if payload.get("status") == "running":
            raise OSError("disk full")
        return real(path, payload)

    monkeypatch.setattr(service, "write_json", fail_on_running)
    status = wait_for(client, start_workbook_run(client))
    assert status["status"] == "failed"
    text = client.get("/metrics").text
    assert sample(text, "forecastiq_forecast_runs_total", status="failed") == 1
    assert sample(text, "forecastiq_runs_in_progress") == 0


def test_forecast_on_invented_workbooks_records_duration(client):
    created = client.post("/datasets/lilly", json={"frequency": "monthly", "brands": ["BRAND-A"]})
    assert created.status_code == 201, created.text
    assert created.json()["products"] == ["BRAND-A"]
    started = client.post("/runs", json={"dataset_id": created.json()["id"], "model_set": "fast",
                                         "models": ["seasonal_naive", "rolling_mean", "flow"]})
    assert started.status_code == 202, started.text
    run_id = started.json()["id"]
    deadline = time.monotonic() + 180
    while time.monotonic() < deadline:
        status = client.get(f"/runs/{run_id}").json()
        if status["status"] not in {"queued", "running"}:
            break
        time.sleep(0.2)
    assert status["status"] == "completed", status
    text = client.get("/metrics").text
    assert sample(text, "forecastiq_forecast_runs_total", status="completed") == 1
    assert sample(text, "forecastiq_forecast_duration_seconds_count") == 1
    assert sample(text, "forecastiq_forecast_duration_seconds_sum") > 0
    assert sample(text, "forecastiq_runs_in_progress") == 0

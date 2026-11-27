"""Shared-key gate: when ENGINE_SHARED_KEY is set, every request needs the matching X-Engine-Key."""
import importlib

import pytest
from fastapi.testclient import TestClient

KEY = "k" * 48


@pytest.fixture
def client_factory(tmp_path):
    def make():
        return TestClient(importlib.import_module("api").create_app(tmp_path / "service"))
    return make


@pytest.fixture
def keyed(monkeypatch, client_factory):
    monkeypatch.setenv("ENGINE_SHARED_KEY", KEY)
    with client_factory() as c:
        yield c


@pytest.fixture
def open_engine(monkeypatch, client_factory):
    monkeypatch.delenv("ENGINE_SHARED_KEY", raising=False)
    with client_factory() as c:
        yield c


def test_missing_key_is_rejected(keyed):
    response = keyed.get("/health")
    assert response.status_code == 401
    assert response.json() == {"detail": "Unauthorized"}


def test_wrong_key_is_rejected(keyed):
    assert keyed.get("/health", headers={"X-Engine-Key": "wrong"}).status_code == 401
    assert keyed.get("/health", headers={"X-Engine-Key": KEY[:-1]}).status_code == 401
    assert keyed.get("/health", headers={"X-Engine-Key": KEY + "x"}).status_code == 401


def test_right_key_is_accepted(keyed):
    response = keyed.get("/health", headers={"X-Engine-Key": KEY})
    assert response.status_code == 200


def test_post_needs_the_key_too(keyed):
    body = {"frequency": "monthly", "brands": ["BRAND-A"]}
    assert keyed.post("/datasets/lilly", json=body).status_code == 401
    assert keyed.post("/datasets/lilly", json=body, headers={"X-Engine-Key": KEY}).status_code == 201


@pytest.mark.parametrize("path", ["/metrics", "/llm/status", "/docs", "/openapi.json", "/runs/abc"])
def test_everything_else_needs_the_key(keyed, path):
    assert keyed.get(path).status_code == 401


@pytest.mark.parametrize("path", ["/healthz", "/ready"])
def test_probe_paths_are_exempt(keyed, path):
    """Container probes call the container directly and carry no header."""
    assert keyed.get(path).status_code == 200


def test_probe_exemption_is_get_only_and_exact(keyed):
    assert keyed.post("/healthz").status_code == 401
    assert keyed.get("/healthz/extra").status_code == 401
    assert keyed.get("//healthz").status_code == 401


def test_metrics_do_not_count_rejected_requests_as_ok(keyed):
    keyed.get("/health")
    text = keyed.get("/metrics", headers={"X-Engine-Key": KEY}).text
    # Rejected before routing, so the path label is "unmatched" (no series per attacker-chosen path).
    assert 'path="unmatched",status="401"' in text


@pytest.mark.parametrize("path", ["/health", "/metrics", "/llm/status"])
def test_unset_key_leaves_the_engine_open(open_engine, path):
    assert open_engine.get(path).status_code == 200


def test_empty_key_counts_as_unset(monkeypatch, client_factory):
    monkeypatch.setenv("ENGINE_SHARED_KEY", "")
    with client_factory() as c:
        assert c.get("/health").status_code == 200

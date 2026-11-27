"""Third-pass contracts: real workers, TestClient, independent numerical checks."""
import importlib
import io
import json
from pathlib import Path
import subprocess
import sys
import time

import pandas as pd
import pytest
from fastapi.testclient import TestClient
from openpyxl import load_workbook

import forecastbench as fb

ROOT = Path(__file__).resolve().parents[1]
MAPPING = {"date": "date", "sell_in": "sell_in", "sell_out": "sell_out",
           "soh": "soh", "product": "product", "events": ["price_cut", "eofy", "december"]}


@pytest.fixture
def client(tmp_path):
    assert (ROOT / "api.py").exists(), "FastAPI backend is missing"
    with TestClient(importlib.import_module("api").create_app(tmp_path / "service")) as c:
        yield c


def upload(client, frequency="monthly", *, raw=None, calendar=True, builtin=False):
    generated, cal = fb.generate_synthetic(frequency, seed=11)
    raw = generated.query("product == 'Product A'") if raw is None else raw
    files = [("files", ("sales.csv", raw.to_csv(index=False), "text/csv"))]
    if calendar:
        files.append(("calendar", ("calendar.csv", cal.to_csv(index=False), "text/csv")))
    response = client.post("/datasets", files=files,
                           data={"mapping": json.dumps(MAPPING), "australian_calendar": str(builtin).lower()})
    assert response.status_code == 201, response.text
    return response.json()


def start_run(client, dataset_id, **kwargs):
    response = client.post("/runs", json={"dataset_id": dataset_id,
        "models": ["seasonal_naive", "rolling_mean", "flow"], "model_set": "fast", **kwargs})
    assert response.status_code == 202, response.text
    run_id = response.json()["id"]
    deadline = time.monotonic() + 120
    while time.monotonic() < deadline:
        result = client.get(f"/runs/{run_id}")
        assert result.status_code == 200, result.text
        if result.json()["status"] not in {"queued", "running"}:
            return run_id, result.json()
        time.sleep(.02)
    pytest.fail("Background run did not finish")


@pytest.fixture(params=["monthly", "weekly"])
def completed(client, request):
    dataset = upload(client, request.param)
    run_id, result = start_run(client, dataset["id"])
    assert result["status"] == "completed", result
    return client, run_id, result, request.param


def test_health_docs_and_upload_mapping(client):
    assert client.get("/health").json()["status"] == "ok"
    assert client.get("/docs").status_code == 200
    assert "/runs/{run_id}/export.xlsx" in client.get("/openapi.json").json()["paths"]
    raw, _ = fb.generate_synthetic("monthly")
    files = [("files", (f"{p}.csv", g.to_csv(index=False), "text/csv"))
             for p, g in raw.groupby("product")]
    response = client.post("/datasets", files=files, data={"mapping": json.dumps(MAPPING)})
    assert response.status_code == 201
    dataset = response.json()
    assert dataset["frequency"] == "monthly"
    assert dataset["products"] == ["Product A", "Product B"]
    assert dataset["date_range"] == {"start": "2023-01-01", "end": "2025-12-01"}
    assert dataset["quality"]["runnable"] is True
    assert dataset["quality"]["missing_periods"] == []
    assert dataset["quality"]["negative_stock"] == []
    assert dataset["quality"]["stock_identity_mismatch"] == []


def test_upload_reports_gaps_negative_stock_identity_and_outliers(client):
    raw, _ = fb.generate_synthetic("monthly")
    raw = raw.query("product == 'Product A'").copy()
    raw = raw.drop(raw.index[5])
    raw.loc[raw.index[9], "soh"] = -100
    raw.loc[raw.index[12], "sell_in"] = 1000000
    result = upload(client, raw=raw, calendar=False)
    q = result["quality"]
    assert q["runnable"] is False
    assert q["missing_months"][0]["date"] == "2023-06-01"
    assert q["negative_stock"] and q["stock_identity_mismatch"] and q["outliers"]
    assert client.post("/runs", json={"dataset_id": result["id"]}).status_code == 422


def test_ranking_series_intervals_runtime_and_skips(completed):
    client, run_id, result, frequency = completed
    assert result["frequency"] == frequency
    assert all(row["runtime_seconds"] > 0 for row in result["ranking"])
    assert {"flat_split", "seasonal_naive", "flow"} <= {r["model"] for r in result["ranking"]}
    for row in result["backtest"]:
        assert {"date", "actual", "predicted", "lower", "upper", "model", "origin", "product"} <= row.keys()
    assert result["forecast"]
    assert all(r["lower"] <= r["predicted"] <= r["upper"] for r in result["forecast"])
    assert client.get(f"/runs/{run_id}/phasing?model=not_a_model").status_code == 422


def test_phasing_exact_percent_and_cents_and_history(completed):
    client, run_id, _, _ = completed
    for model in ["best", "flow", "seasonal_naive"]:
        response = client.get(f"/runs/{run_id}/phasing", params={"model": model, "annual_total": 100000000})
        assert response.status_code == 200, response.text
        rows = response.json()["products"][0]["months"]
        assert len(rows) == 12
        assert sum(r["percent"] for r in rows) == 100
        assert sum(r["amount"] for r in rows) == 100000000
        assert sum(r["flat_percent"] for r in rows) == 100
        assert sum(r["historical_percent"] for r in rows) == 100
        assert rows[0]["flat_percent"] == 8.33
    assert client.get(f"/runs/{run_id}/phasing?annual_total=-1").status_code == 422


def test_drivers_headline_and_narrative_match_run(completed):
    client, run_id, result, frequency = completed
    drivers = client.get(f"/runs/{run_id}/drivers?month=8")
    assert drivers.status_code == 200, drivers.text
    row = drivers.json()["drivers"][0]
    assert pd.Timestamp(row["date"]).month == 8
    assert {"forecast_sell_out", "projected_stock", "target_cover_weeks", "gap", "events", "explanation"} <= row.keys()
    assert "stock" in row["explanation"].lower()
    headline = client.get(f"/runs/{run_id}/headline").json()
    product = headline["products"][0]
    selected = client.get(f"/runs/{run_id}/phasing").json()["products"][0]["model"]
    assert product["model"] == selected
    for name, field in [(selected, "model_error_percent"), ("flat_split", "flat_error_percent")]:
        pred = [r for r in result["backtest"] if r["model"] == name]
        expected = sum(abs(r["predicted"] - r["actual"]) for r in pred) / sum(abs(r["actual"]) for r in pred) * 100
        assert product[field] == pytest.approx(expected)
        assert f"{expected:.2f}%" in product["sentence"]
    assert headline["run_id"] == run_id
    paragraph = client.get(f"/runs/{run_id}/narrative").json()["paragraph"]
    assert f"{product['model_error_percent']:.2f}%" in paragraph
    assert "forecast" in paragraph.lower()
    assert run_id not in paragraph
    assert chr(0x2014) not in paragraph
    assert client.get(f"/runs/{run_id}/drivers?month=13").status_code == 422


def test_scenario_shock_and_cover_change_direction_without_mutating_base(completed):
    client, run_id, _, _ = completed
    base = client.get(f"/runs/{run_id}/phasing?model=flow").json()
    scenario = client.post(f"/runs/{run_id}/scenario",
        json={"month": 8, "sell_out_shock_percent": 20, "target_cover_weeks": 10})
    assert scenario.status_code == 200, scenario.text
    comparison = scenario.json()["products"][0]
    month = next(r for r in comparison["months"] if pd.Timestamp(r["date"]).month == 8)
    assert month["scenario_forecast"] > month["base_forecast"]
    assert month["scenario_percent"] > month["base_percent"]
    assert sum(r["scenario_percent"] for r in comparison["months"]) == 100
    assert comparison["drivers"]
    assert client.get(f"/runs/{run_id}/phasing?model=flow").json() == base
    assert client.post(f"/runs/{run_id}/scenario", json={"sell_out_shock_percent": -101}).status_code == 422


def test_scenario_event_removal_changes_learned_flow(client):
    dataset = upload(client)
    run_id, result = start_run(client, dataset["id"])
    assert result["status"] == "completed"
    response = client.post(f"/runs/{run_id}/scenario",
        json={"event_changes": [{"event": "price_cut", "month": 4, "action": "remove"}]})
    assert response.status_code == 200, response.text
    rows = response.json()["products"][0]["months"]
    march = next(r for r in rows if pd.Timestamp(r["date"]).month == 3)
    assert march["scenario_forecast"] < march["base_forecast"]
    added = client.post(f"/runs/{run_id}/scenario",
        json={"event_changes": [{"event": "price_cut", "month": 8, "action": "add"}]})
    july = next(r for r in added.json()["products"][0]["months"] if pd.Timestamp(r["date"]).month == 7)
    assert july["scenario_forecast"] > july["base_forecast"]
    assert client.post(f"/runs/{run_id}/scenario",
        json={"event_changes": [{"event": "unknown", "month": 8, "action": "add"}]}).status_code == 422


def test_builtin_calendar_is_opt_in_assumption_and_aligns_sunday_weeks(client):
    dataset = upload(client, "weekly", calendar=False, builtin=True)
    assert dataset["assumptions"]
    run_id, result = start_run(client, dataset["id"])
    assert result["status"] == "completed"
    drivers = client.get(f"/runs/{run_id}/drivers?month=4").json()
    assert drivers["assumptions"]
    assert any("PBS" in event["label"] for row in drivers["drivers"] for event in row["events"])
    book = load_workbook(io.BytesIO(client.get(f"/runs/{run_id}/export.xlsx").content), data_only=True)
    assert "assumptions" in book["Drivers"]["D2"].value.lower()
    from forecastbench.calendar import assumption_calendar
    dates = pd.date_range("2024-03-03", "2025-01-26", freq="W-SUN")
    calendar = assumption_calendar(dates, "weekly")
    assert calendar.loc["2024-03-31", "event_pbs_april"] == 1
    assert calendar.loc["2024-10-27", "event_safety_net_stockpiling"] == 1
    assert calendar.loc["2025-01-05", "event_january_dip"] == 1
    assert calendar.loc["2024-12-22", "event_supplier_closure"] == 1
    explicit = upload(client, calendar=True, builtin=True)
    assert not explicit["assumptions"], "Supplied calendars take precedence"


def test_excel_is_numeric_formatted_and_matches_json(completed):
    client, run_id, result, frequency = completed
    response = client.get(f"/runs/{run_id}/export.xlsx?annual_total=100000000")
    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("application/vnd.openxmlformats")
    book = load_workbook(io.BytesIO(response.content), data_only=True)
    assert book.sheetnames == ["Forecast", "Phasing", "Drivers", "Accuracy"]
    for sheet in book:
        assert sheet.freeze_panes == "A2"
        assert sheet.auto_filter.ref
        assert sheet["A1"].font.bold
    phasing = list(book["Phasing"].values)
    headers = list(phasing[0])
    assert sum(r[headers.index("Percent")] for r in phasing[1:]) == pytest.approx(1)
    assert sum(r[headers.index("Amount")] for r in phasing[1:]) == 100000000
    forecast_headers = list(next(book["Forecast"].values))
    assert {"Unadjusted forecast", "Adjusted forecast", "Lower", "Upper", "Flat baseline"} <= set(forecast_headers)
    assert book["Drivers"].max_row > 1
    assert book["Accuracy"].max_row == len(result["ranking"]) + 1


def test_errors_missing_auxiliaries_and_persisted_run(client, tmp_path):
    assert client.get("/runs/missing").status_code == 404
    assert client.post("/runs", json={"dataset_id": "missing"}).status_code == 404
    assert client.post("/datasets", files={"files": ("bad.csv", "x,y\n1,2", "text/csv")},
                       data={"mapping": "not json"}).status_code == 422
    dataset = upload(client)
    assert client.post("/runs", json={"dataset_id": dataset["id"], "horizon": 0}).status_code == 422
    assert client.post("/runs", json={"dataset_id": dataset["id"], "models": ["unknown"]}).status_code == 422
    raw, _ = fb.generate_synthetic("monthly")
    mapping = {"date": "date", "sell_in": "sell_in"}
    response = client.post("/datasets", files={"files": ("sales.csv",
        raw.query("product == 'Product A'").to_csv(index=False), "text/csv")},
        data={"mapping": json.dumps(mapping)})
    run_id, result = start_run(client, response.json()["id"])
    assert result["status"] == "completed"
    assert any(r["model"] == "flow" and "sell-out" in r["reason"] for r in result["skips"])
    assert client.get(f"/runs/{run_id}/drivers").status_code == 409
    assert client.post(f"/runs/{run_id}/scenario", json={}).status_code == 409
    assert client.get(f"/runs/{run_id}/headline").json()["products"][0]["model"] != "flow"
    with TestClient(importlib.import_module("api").create_app(tmp_path / "service")) as restarted:
        assert restarted.get(f"/runs/{run_id}").json() == result
        assert restarted.get(f"/runs/{run_id}/export.xlsx").status_code == 200


def test_noop_scenario_preserves_historical_events_without_calendar(client):
    dataset = upload(client, calendar=False)
    run_id, result = start_run(client, dataset["id"])
    assert result["status"] == "completed"
    response = client.post(f"/runs/{run_id}/scenario", json={})
    assert response.status_code == 200
    for row in response.json()["products"][0]["months"]:
        assert row["scenario_forecast"] == pytest.approx(row["base_forecast"], abs=1e-7)


def test_mixed_eligible_products_keep_usable_outputs_and_report_skips(client):
    raw, _ = fb.generate_synthetic("monthly")
    raw.loc[raw["product"].eq("Product B"), "sell_in"] = 0
    dataset = upload(client, raw=raw)
    run_id, result = start_run(client, dataset["id"])
    assert result["status"] == "completed"
    for route in ["phasing", "headline", "narrative", "drivers"]:
        response = client.get(f"/runs/{run_id}/{route}")
        assert response.status_code == 200, response.text
        assert response.json()["skips"]
    assert client.get(f"/runs/{run_id}/export.xlsx").status_code == 200
    assert client.get(f"/runs/{run_id}/phasing?product=Product%20B").status_code == 409


def test_failed_background_run_returns_diagnostics(client):
    dataset = upload(client)
    run_id, result = start_run(client, dataset["id"], horizon=100)
    assert result["status"] == "failed"
    assert result["skips"] and result["error"]
    assert client.get(f"/runs/{run_id}/phasing").status_code == 409


@pytest.mark.parametrize("sku", ["=2+2", "001"])
def test_unexpected_headers_month_end_dates_and_excel_text_are_preserved(client, sku):
    raw, _ = fb.generate_synthetic("monthly")
    raw = raw.query("product == 'Product A'").copy()
    raw["product"] = sku
    raw["date"] = pd.to_datetime(raw.date) + pd.offsets.MonthEnd(0)
    raw = raw.rename(columns={"date": "Posting Date", "sell_in": "Orders", "sell_out": "Demand",
                              "soh": "Closing stock", "product": "SKU"})
    mapping = {"date": "Posting Date", "sell_in": "Orders", "sell_out": "Demand",
               "soh": "Closing stock", "product": "SKU"}
    response = client.post("/datasets", files={"files": ("unusual.csv", raw.to_csv(index=False), "text/csv")},
                           data={"mapping": json.dumps(mapping)})
    assert response.status_code == 201
    assert response.json()["date_range"] == {"start": "2023-01-01", "end": "2025-12-01"}
    assert response.json()["products"] == [sku]
    run_id, result = start_run(client, response.json()["id"])
    assert result["status"] == "completed"
    book = load_workbook(io.BytesIO(client.get(f"/runs/{run_id}/export.xlsx").content), data_only=False)
    assert book["Forecast"]["A2"].value == sku
    assert book["Forecast"]["A2"].data_type == "s"


def test_cli_excel_flag_exports_workbook(tmp_path):
    raw, _ = fb.generate_synthetic("monthly")
    source = tmp_path / "sales.csv"
    raw.query("product == 'Product A'").to_csv(source, index=False)
    result = subprocess.run([sys.executable, "bench.py", str(source), "--date", "date",
        "--sell-in", "sell_in", "--sell-out", "sell_out", "--soh", "soh",
        "--models", "flow", "--excel", "--annual-total", "100000000",
        "--output", str(tmp_path / "cli")], cwd=ROOT, capture_output=True, text=True, timeout=90)
    assert result.returncode == 0, result.stdout + result.stderr
    book = load_workbook(tmp_path / "cli" / "forecast.xlsx", data_only=True)
    assert book.sheetnames == ["Forecast", "Phasing", "Drivers", "Accuracy"]
    assert book["Phasing"].max_row == 13
    headers, *rows = list(book["Accuracy"].values)
    assert all(isinstance(row[list(headers).index("Same period last year WAPE")], float) for row in rows)

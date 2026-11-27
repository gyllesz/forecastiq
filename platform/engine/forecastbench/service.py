"""Local durable dataset/run storage and a serialized background work queue."""
from concurrent.futures import ThreadPoolExecutor
import hashlib
import io
import json
from pathlib import Path
import os
import threading
import time
import uuid
from datetime import datetime, timezone

import numpy as np
import pandas as pd

from .data import detect_frequency, encode_events, load_csv, load_calendar
from .calendar import assumption_calendar, CALENDAR_ASSUMPTIONS
from . import outputs as outputs_module, selection
from .outputs import RunOutputs, OutputUnavailable, NO_FORECAST
from . import ROOT
from . import llm


# Folder holding the three invented workbooks. Overridden in containers with FORECASTIQ_DATA_DIR.
DATA_DIR = Path(os.environ.get("FORECASTIQ_DATA_DIR", ROOT / "data"))
# Protocol value the web app and its saved answers use for workbook-backed datasets.
SOURCE_TAG = "lilly"
WORKBOOK_ASSUMPTIONS = [
    "The event calendar (public holidays by state, end of financial year, Christmas and Boxing Day, December, "
    "PBS 1 April and 1 October proxies) is our assumption; none was supplied with the workbooks."
]
WORKBOOKS = (
    "orders.xlsx",
    "pharmacy-sales.xlsx",
    "wholesaler-stock.xlsx",
)


class UnknownProduct(Exception):
    pass


def write_json(path, value):
    temporary = path.with_suffix(".tmp")
    temporary.write_text(json.dumps(value, indent=2, allow_nan=False), encoding="utf-8")
    temporary.replace(path)


def quality_report(raw, mapping):
    sources = [mapping.get(c) for c in ["date", "sell_in", "sell_out", "soh", "product"] if mapping.get(c)]
    if len(sources) != len(set(sources)):
        raise ValueError("Each role must map to a different column")
    missing = set(sources + mapping.get("events", [])) - set(raw)
    if missing:
        raise ValueError(f"Missing mapped columns: {sorted(missing)}; map the exact CSV headers")
    encode_events(raw, mapping.get("events", []))
    frame = raw[sources].rename(columns={v: k for k, v in mapping.items() if k != "events" and v})
    frame["date"] = pd.to_datetime(frame.date, errors="raise")
    if frame.date.isna().any() or frame.date.dt.tz is not None:
        raise ValueError("Dates must be nonempty timezone-free calendar dates")
    if "product" not in frame:
        frame["product"] = "all"
    if frame["product"].isna().any():
        raise ValueError("Product identifiers cannot be empty")
    frame["product"] = frame["product"].astype(str)
    report = {k: [] for k in ["missing_periods", "missing_months", "negative_stock",
        "stock_identity_mismatch", "outliers", "duplicates", "invalid_values"]}
    frequencies = set()
    for product, group in frame.groupby("product", sort=True):
        g = group.sort_values("date").set_index("date")
        frequency = detect_frequency(g.index)
        frequencies.add(frequency)
        if frequency == "monthly":
            g.index = g.index.to_period("M").to_timestamp()
        for date in g.index[g.index.duplicated()]:
            report["duplicates"].append({"product": product, "date": date.strftime("%Y-%m-%d")})
        expected = pd.date_range(g.index.min(), g.index.max(), freq="MS" if frequency == "monthly" else "7D")
        for date in expected.difference(g.index):
            row = {"product": product, "date": date.strftime("%Y-%m-%d")}
            report["missing_periods"].append(row)
            if frequency == "monthly":
                report["missing_months"].append(row)
        if frequency == "weekly" and not g.index.isin(expected).all():
            report["invalid_values"].append({"product": product, "column": "date",
                                             "reason": "Weekly dates must share one weekday"})
        for column in ["sell_in", "sell_out", "soh"]:
            if column not in g:
                continue
            g[column] = pd.to_numeric(g[column], errors="coerce")
            invalid = ~np.isfinite(g[column]) | g[column].lt(0)
            for date, value in g.loc[invalid, column].items():
                row = {"product": product, "date": date.strftime("%Y-%m-%d"), "column": column,
                       "value": float(value) if np.isfinite(value) else None}
                report["invalid_values"].append(row)
                if column == "soh" and value < 0:
                    report["negative_stock"].append(row)
            median = g[column].median()
            mad = (g[column] - median).abs().median()
            threshold = max(6 * mad, abs(median) * 2, 1)
            for date, value in g.loc[(g[column] - median).abs() > threshold, column].items():
                report["outliers"].append({"product": product, "date": date.strftime("%Y-%m-%d"),
                    "column": column, "value": float(value), "median": float(median)})
        if {"sell_out", "soh"} <= set(g) and not g.index.has_duplicates:
            residual = g.soh.diff() - g.sell_in + g.sell_out
            contiguous = pd.Series(g.index.to_period("M").astype(int), index=g.index).diff().eq(1) if frequency == "monthly" else (
                pd.Series(g.index, index=g.index).diff().eq(pd.Timedelta(days=7)))
            threshold = max(1, float(g.sell_out.median()) * .02)
            for date, value in residual.loc[contiguous & residual.abs().gt(1e-5)].items():
                report["stock_identity_mismatch"].append({"product": product,
                    "date": date.strftime("%Y-%m-%d"), "residual": float(value),
                    "flow_skip_threshold": threshold, "exceeds_flow_tolerance": abs(value) > threshold})
    if len(frequencies) != 1:
        raise ValueError("Products must share a single input frequency")
    report["runnable"] = not any(report[k] for k in ["missing_periods", "duplicates", "invalid_values"])
    report["definitions"] = {
        "stock_identity": "Closing SOH change minus sell-in plus sell-out; first period and gaps unscored.",
        "outliers": "Review flags only: absolute deviation exceeds max(6 median absolute deviations, "
                    "2 absolute medians, 1 unit). Not removed.",
        "missing_periods": "Unknown periods are reported, never filled with invented sales."}
    frequency = frequencies.pop()
    if frequency == "monthly":
        frame["date"] = frame.date.dt.to_period("M").dt.to_timestamp()
    return frame, frequency, report


def latest_actual_month(data):
    """Latest month with order actuals. A weekly series ends in the month of its last week's Sunday."""
    ends = [frame.index.max() + (pd.Timedelta(days=6) if data.frequency == "weekly" else pd.Timedelta(0))
            for frame in data.products.values()]
    return max(ends).strftime("%Y-%m") if ends else None


def cut_dataset(data, as_of):
    """Drop CSV periods after the end of month `as_of`; weekly keeps weeks ending by then."""
    end = pd.Period(as_of, freq="M").end_time.normalize()
    products = {}
    for name, frame in data.products.items():
        last = frame.index + (pd.Timedelta(days=6) if data.frequency == "weekly" else pd.Timedelta(0))
        kept = frame.loc[last <= end]
        if len(kept) >= 3:
            products[name] = kept
    if not products:
        raise ValueError(f"No product has at least three periods on or before {as_of}")
    return type(data)(products, data.frequency, data.source_frequency,
                      data.notices + [f"Data as of the end of {as_of}: later periods are excluded."])


def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def run_fingerprint(meta, options, names):
    """Identifies a run by what it computes: dataset content, models and settings, never ids."""
    content = {key: meta.get(key) for key in ["source", "frequency", "input_sha256", "calendar_sha256",
                                              "mapping", "assumptions", "products"]}
    settings = {key: options.get(key) for key in ["horizon", "min_train", "step", "rank_metric", "as_of"]}
    text = json.dumps({"dataset": content, "settings": settings, "models": sorted(names)},
                      sort_keys=True, default=str)
    return hashlib.sha256(text.encode()).hexdigest()


class Service:
    def __init__(self, root, metrics=None):
        self.root = Path(root)
        self.metrics = metrics
        for name in ["datasets", "runs", "submissions"]:
            (self.root / name).mkdir(parents=True, exist_ok=True)
        self.executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="forecastbench")
        self.lock = threading.Lock()
        self.workbook_lock = threading.Lock()
        self.commentary_lock = threading.Lock()
        self.commentary_cache = {}
        self.workbook_data = {}
        self.workbook_cuts = {}
        self.workbook_datasets = {}
        self.store_lock = threading.Lock()
        self.start_lock = threading.Lock()
        # An unknown method id in method_selection.json stops the service here, not at the first request.
        selection.load(outputs_module.METHOD_SELECTION)
        # A killed process cannot honestly retain a running status after restart.
        for path in (self.root / "runs").glob("*/status.json"):
            status = json.loads(path.read_text())
            if status["status"] in {"queued", "running"}:
                write_json(path, {**status, "status": "failed",
                                  "error": "Service restarted before this run completed; start a new run"})

    def close(self):
        self.executor.shutdown(wait=True)

    def directory(self, kind, identifier):
        try:
            uuid.UUID(identifier)
        except (ValueError, AttributeError):
            raise KeyError(identifier)
        path = self.root / kind / identifier
        if not path.is_dir():
            raise KeyError(identifier)
        return path

    def upload(self, files, mapping, calendar=None, builtin=False):
        if not files:
            raise ValueError("Upload at least one CSV")
        raws = [pd.read_csv(io.BytesIO(content), dtype={mapping["product"]: str} if mapping.get("product") else None)
                for content in files]
        if any(set(r.columns) != set(raws[0].columns) for r in raws):
            raise ValueError("Multiple CSVs must share columns and mapping; upload different schemas separately")
        raw = pd.concat(raws, ignore_index=True)
        if raw.empty:
            raise ValueError("CSV has no observations")
        frame, frequency, quality = quality_report(raw, mapping)
        identifier = str(uuid.uuid4())
        directory = self.root / "datasets" / identifier
        directory.mkdir()
        raw.to_csv(directory / "sales.csv", index=False)
        if calendar is not None:
            (directory / "calendar.csv").write_bytes(calendar)
            load_calendar(directory / "calendar.csv", date=mapping["date"], events=mapping.get("events", []),
                          frequency=frequency)
        assumptions = list(CALENDAR_ASSUMPTIONS) if builtin and calendar is None else []
        summary = {"id": identifier, "frequency": frequency, "products": sorted(frame["product"].unique()),
            "date_range": {"start": frame.date.min().strftime("%Y-%m-%d"),
                           "end": frame.date.max().strftime("%Y-%m-%d")},
            "quality": quality, "mapping": mapping, "assumptions": assumptions,
            "input_sha256": hashlib.sha256((directory / "sales.csv").read_bytes()).hexdigest(),
            "calendar_sha256": hashlib.sha256(calendar).hexdigest() if calendar is not None else None}
        write_json(directory / "dataset.json", summary)
        return summary

    def workbook_source(self, as_of=None):
        """Workbook data, cut at the end of month `as_of` when given. Callers hold workbook_lock."""
        from loaders.workbooks import load_workbooks
        directory = DATA_DIR.resolve()
        missing = [name for name in WORKBOOKS if not (directory / name).is_file()]
        if missing:
            raise ValueError(f"Missing source workbooks: {', '.join(missing)}")
        if directory not in self.workbook_data:
            self.workbook_data[directory] = load_workbooks(directory)
        if as_of is None:
            return self.workbook_data[directory]
        key = (directory, as_of)
        if key not in self.workbook_cuts:
            self.workbook_cuts[key] = self.workbook_data[directory].cut(as_of)
        return self.workbook_cuts[key]

    def workbook_rows(self, as_of=None):
        with self.workbook_lock:
            return self.workbook_source(as_of)

    def workbook_dataset(self, frequency, brands, as_of=None):
        from loaders.workbooks import australian_calendar
        directory = DATA_DIR.resolve()
        key = (directory, frequency, tuple(sorted(brands or [])), as_of)
        with self.workbook_lock:
            real = self.workbook_source(as_of)
            if key not in self.workbook_datasets:
                data = real.dataset(frequency, brands)
                if not data.products:
                    raise ValueError("No eligible brands")
                first = min(f.index.min() for f in data.products.values())
                last = max(f.index.max() for f in data.products.values())
                calendar = australian_calendar(first - pd.Timedelta(days=60),
                                               last + pd.Timedelta(days=430), frequency)
                for frame in data.products.values():
                    for column in calendar:
                        frame[column] = calendar[column].reindex(frame.index).to_numpy()
                data.notices.extend(WORKBOOK_ASSUMPTIONS)
                if as_of is not None:
                    data.notices.append(f"Data as of the end of {as_of}: later orders, pharmacy sales and stock are excluded.")
                self.workbook_datasets[key] = (data, calendar)
            data, calendar = self.workbook_datasets[key]
            return data, calendar, real.sources

    def upload_workbooks(self, frequency, brands=None):
        data, calendar, sources = self.workbook_dataset(frequency, brands)
        identifier = str(uuid.uuid4())
        directory = self.root / "datasets" / identifier
        directory.mkdir()
        summary = {"id": identifier, "source": SOURCE_TAG, "frequency": frequency,
                   "products": sorted(data.products),
                   "date_range": {"start": min(f.index.min() for f in data.products.values()).strftime("%Y-%m-%d"),
                                  "end": max(f.index.max() for f in data.products.values()).strftime("%Y-%m-%d")},
                   "quality": {"runnable": True, "source": SOURCE_TAG}, "mapping": {"events": []},
                   "input_sha256": hashlib.sha256(json.dumps(sources, sort_keys=True).encode()).hexdigest(),
                   "calendar_sha256": None, "assumptions": list(WORKBOOK_ASSUMPTIONS),
                   "lilly_sources": sources, "brands": brands}
        write_json(directory / "dataset.json", summary)
        return summary

    def observed(self, identifier, product=None):
        directory = self.directory("datasets", identifier)
        meta = json.loads((directory / "dataset.json").read_text())
        if meta.get("source") != SOURCE_TAG or meta["frequency"] != "monthly":
            raise OutputUnavailable("Observed months exist only for monthly workbook datasets")
        data, _, _ = self.workbook_dataset(meta["frequency"], meta["brands"])
        with self.workbook_lock:
            inventory = self.workbook_data[DATA_DIR.resolve()].inventory
        products = []
        for name, frame in sorted(data.products.items()):
            later = inventory.loc[inventory.brand.eq(name) & inventory.date.gt(frame.index.max())]
            rows = []
            for row in later.sort_values("date").itertuples(index=False):
                values = {key: None if pd.isna(value) else float(value)
                          for key, value in [("sell_out", row.sell_out),
                                             ("soh_estimated", row.soh), ("doh", row.doh)]}
                rows.append({"date": row.date.strftime("%Y-%m-%d"), **values,
                             "skus": int(row.inventory_skus), "complete_skus": int(row.complete_skus),
                             "complete": all(value is not None for value in values.values())})
            products.append({"product": name, "rows": rows})
        if product is not None:
            products = [item for item in products if item["product"] == product]
            if not products:
                raise UnknownProduct(product)
        return {"dataset_id": identifier, "source": SOURCE_TAG,
                "note": "Stock is estimated from days on hand and pharmacy sales. Blank months are unknown, "
                        "not zero. These months are after the order data ends, so no order forecast can be scored on them.",
                "products": products}

    def customers(self, identifier, product=None, as_of=None):
        """Weekly orders per customer and each customer's detected ordering rhythm."""
        from .models import customer_rhythm
        directory = self.directory("datasets", identifier)
        meta = json.loads((directory / "dataset.json").read_text())
        if meta.get("source") != SOURCE_TAG:
            raise OutputUnavailable("Customer order histories exist only for workbook datasets")
        data, _, _ = self.workbook_dataset("weekly", meta["brands"], as_of)
        names = sorted(data.products)
        if product is not None:
            if product not in names:
                raise UnknownProduct(product)
            names = [product]
        products = []
        for name in names:
            frame = data.products[name]
            customers = []
            for column in [c for c in frame if c.startswith("customer_")]:
                values = frame[column].to_numpy(dtype=float)
                if not values.any():
                    continue
                rhythm = customer_rhythm(values)
                next_week = next(frame.index[-1] + pd.Timedelta(weeks=i) for i in range(1, 5)
                                 if (len(values) + i - 1) % rhythm["period_weeks"] == rhythm["phase"])
                customers.append({"customer": column.removeprefix("customer_"), "orders": values.tolist(),
                                  "total": float(values.sum()),
                                  "rhythm": {key: rhythm[key] for key in ["period_weeks", "phase", "matched", "of"]}
                                  | {"next_order_week": next_week.strftime("%Y-%m-%d")}})
            products.append({"product": name, "weeks": [d.strftime("%Y-%m-%d") for d in frame.index],
                             "customers": sorted(customers, key=lambda c: -c["total"])})
        return {"dataset_id": identifier, "as_of": as_of, "products": products,
                "note": "Weeks begin Monday. Posting dates stand in for order dates. Rhythm is the 1, 2 or "
                        "4-week cycle the purchase-cycle method detects from history; matched counts recent "
                        "order weeks that fell on the expected week of the cycle."}

    def dataset(self, identifier, as_of=None):
        directory = self.directory("datasets", identifier)
        meta = json.loads((directory / "dataset.json").read_text())
        if not meta["quality"]["runnable"]:
            raise ValueError("Dataset is not runnable; reconcile the data-quality report and upload again")
        if meta.get("source") == SOURCE_TAG:
            data, calendar, _ = self.workbook_dataset(meta["frequency"], meta["brands"], as_of)
            return data, calendar, meta
        data, calendar, meta = self.csv_dataset(directory, meta)
        if as_of is not None:
            data = cut_dataset(data, as_of)
        return data, calendar, meta

    def csv_dataset(self, directory, meta):
        m = meta["mapping"]
        data = load_csv(directory / "sales.csv", date=m["date"], sell_in=m["sell_in"],
                        sell_out=m.get("sell_out"), soh=m.get("soh"), product=m.get("product"),
                        events=m.get("events", []))
        calendar = None
        if (directory / "calendar.csv").exists():
            calendar = load_calendar(directory / "calendar.csv", date=m["date"], events=m.get("events", []),
                                     frequency=data.frequency)
        elif meta["assumptions"]:
            first = min(f.index.min() for f in data.products.values())
            last = max(f.index.max() for f in data.products.values())
            dates = pd.date_range(first, last + pd.Timedelta(days=450),
                                  freq="MS" if data.frequency == "monthly" else "7D")
            calendar = assumption_calendar(dates, data.frequency)
            data.notices.extend(meta["assumptions"])
            for frame in data.products.values():
                for c in calendar:
                    frame[c] = calendar[c].reindex(frame.index).fillna(0).values
        return data, calendar, meta

    def start(self, options):
        from .models import known, select_models
        data, calendar, meta = self.dataset(options["dataset_id"], options.get("as_of"))
        requested = options.get("models")
        if requested is not None:
            if not requested or not all(known(name) for name in requested):
                raise ValueError("Select nonempty known model names")
        names = select_models(requested, fast=options["model_set"] == "fast")
        if not names:
            raise ValueError("No quick candidates selected for fast mode")
        names = list(dict.fromkeys(names + ["seasonal_naive", "rolling_mean", "flat_split"]))
        # Methods named for these brands in method_selection.json are computed so the run can serve them.
        chosen = selection.model_ids(selection.load(outputs_module.METHOD_SELECTION), list(data.products), data.frequency)
        names = list(dict.fromkeys(names + chosen))
        fingerprint = run_fingerprint(meta, options, names)
        with self.start_lock:
            finished = self.finished_run(fingerprint)
            if finished is not None:
                return {**finished, "reused": True}
            identifier = str(uuid.uuid4())
            directory = self.root / "runs" / identifier
            directory.mkdir()
            (directory / "fingerprint").write_text(fingerprint)
            status = {"id": identifier, "status": "queued", "dataset_id": meta["id"], "options": options,
                      "as_of": options.get("as_of"), "latest_actual_month": latest_actual_month(data)}
            write_json(directory / "status.json", status)
        self.executor.submit(self.execute, directory, status, data, calendar, meta, names)
        return {**status, "reused": False}

    def finished_run(self, fingerprint):
        """A completed run with the same dataset content, models and options, or None."""
        folders = sorted((self.root / "runs").iterdir(), key=lambda p: p.stat().st_mtime, reverse=True)
        for folder in folders:
            marker = folder / "fingerprint"
            if not marker.is_file() or marker.read_text() != fingerprint:
                continue
            status = json.loads((folder / "status.json").read_text())
            if status["status"] == "completed":
                return status
        return None

    def execute(self, directory, status, data, calendar, meta, names):
        started = time.perf_counter()
        if self.metrics:
            self.metrics.in_progress.inc()
        try:
            import bench
            with self.lock:
                write_json(directory / "status.json", {**status, "status": "running"})
            options = status["options"]
            args = bench.parser().parse_args(["--output", str(directory / "results")])
            args.models = list(names)  # Ids such as median(a,b) hold commas, so a list, not a joined string.
            for name in ["horizon", "min_train", "step"]:
                setattr(args, name, options.get(name))
            args.rank_by = options["rank_metric"]
            args.csv = None if meta.get("source") == SOURCE_TAG else self.root / "datasets" / meta["id"] / "sales.csv"
            args.event = meta["mapping"].get("events", [])
            result = bench.run(args, dataset=data, calendar=calendar, render_charts=False,
                               sources=meta.get("lilly_sources"))
            if meta.get("source") == SOURCE_TAG:
                provenance_path = directory / "results" / "run.json"
                provenance = json.loads(provenance_path.read_text())
                write_json(provenance_path, {**provenance, "input_sha256": meta["input_sha256"]})
            outputs = RunOutputs(directory / "results", dataset=data, calendar=calendar,
                                 run_id=status["id"], assumptions=meta["assumptions"])
            payload = outputs.results()
            final = {**status, **payload, "status": "completed" if result == 0 else "failed"}
            if result:
                final["error"] = NO_FORECAST if len(data.products) == 1 else NO_FORECAST.replace("this brand", "these brands")
        except Exception as exc:
            final = {**status, "status": "failed", "error": f"{type(exc).__name__}: {exc}"}
        finally:
            if self.metrics:
                self.metrics.in_progress.dec()
        if self.metrics:
            self.metrics.forecast_duration.observe(time.perf_counter() - started)
            self.metrics.forecast_runs.labels(final["status"]).inc()
        with self.lock:
            write_json(directory / "status.json", final)

    def status(self, identifier):
        path = self.directory("runs", identifier) / "status.json"
        with self.lock:
            return json.loads(path.read_text())

    @staticmethod
    def unavailable_reason(status):
        if status["status"] == "failed":
            return status.get("error") or "This run failed and has no results."
        return f"This run is still {status['status']}. Try again shortly."

    def outputs(self, identifier):
        status = self.status(identifier)
        if status["status"] != "completed":
            raise OutputUnavailable(self.unavailable_reason(status))
        data, calendar, meta = self.dataset(status["dataset_id"], status.get("as_of"))
        return RunOutputs(self.directory("runs", identifier) / "results",
                          dataset=data, calendar=calendar, run_id=identifier, assumptions=meta["assumptions"],
                          overrides=self.overrides())

    # Analyst records: overrides and notes are keyed by product and month, never by run.

    def records(self, name):
        path = self.root / f"{name}.json"
        with self.store_lock:
            return json.loads(path.read_text()) if path.exists() else []

    def update_records(self, name, change):
        path = self.root / f"{name}.json"
        with self.store_lock:
            rows = json.loads(path.read_text()) if path.exists() else []
            rows, result = change(rows)
            write_json(path, rows)
        return result

    def overrides(self, product=None):
        return [o for o in self.records("overrides") if product is None or o["product"] == product]

    def add_override(self, product, month, reason, by=None, share=None, units=None):
        from .channel import parse_month
        parse_month(month)
        if not reason or not reason.strip():
            raise ValueError("An override needs a reason")
        if (share is None) == (units is None):
            raise ValueError("Give exactly one of share or units")
        override = {"id": str(uuid.uuid4()), "product": product, "month": month, "share": share,
                    "units": units, "reason": reason.strip(), "by": by, "created_at": now()}
        # One override per product and month: a new one replaces the old.
        return self.update_records("overrides", lambda rows: (
            [o for o in rows if (o["product"], o["month"]) != (product, month)] + [override], override))

    def delete_override(self, identifier):
        def change(rows):
            kept = [o for o in rows if o["id"] != identifier]
            if len(kept) == len(rows):
                raise KeyError(identifier)
            return kept, {"deleted": identifier}
        return self.update_records("overrides", change)

    def notes(self, product=None):
        return [n for n in self.records("notes") if product is None or n["product"] == product]

    def add_note(self, product, month, text, by=None):
        from .channel import parse_month
        parse_month(month)
        if not text or not text.strip():
            raise ValueError("A note needs text")
        note = {"id": str(uuid.uuid4()), "product": product, "month": month, "text": text.strip(),
                "by": by, "created_at": now()}
        return self.update_records("notes", lambda rows: (rows + [note], note))

    def split(self, identifier):
        """Selected split per product and month for a run, with overrides applied."""
        view = self.outputs(identifier)
        phased = view.phasing(product=None)
        return {p["product"]: {"model": p["model"], "months": {
            m["date"][:7]: {"share": m["percent"], "units": m["forecast"], "overridden": m["overridden"],
                            "override": m["override"]} for m in p["months"]}} for p in phased["products"]}

    def submit(self, identifier, by=None):
        status = self.status(identifier)
        products = self.split(identifier)
        submission = {"submission_id": str(uuid.uuid4()), "run_id": identifier, "submitted_at": now(),
                      "by": by, "as_of": status.get("as_of"), "frequency": self.outputs(identifier).data.frequency,
                      "latest_actual_month": status.get("latest_actual_month"), "products": products}
        write_json(self.root / "submissions" / f"{submission['submission_id']}.json", submission)
        return {key: submission[key] for key in ["submission_id", "run_id", "submitted_at"]}

    def submission_records(self):
        rows = [json.loads(p.read_text()) for p in (self.root / "submissions").glob("*.json")]
        return sorted(rows, key=lambda s: s["submitted_at"])

    def submissions(self):
        return [{k: s.get(k) for k in ["submission_id", "run_id", "submitted_at", "by", "as_of", "frequency",
                                       "latest_actual_month"]} for s in self.submission_records()]

    def changes(self, identifier, against="latest"):
        records = self.submission_records()
        if against == "latest":
            # Weekly and monthly splits are separate versions; compare like with like.
            frequency = self.outputs(identifier).data.frequency
            records = [s for s in records if s.get("frequency") == frequency]
            if not records:
                raise KeyError(f"No {frequency} submissions yet")
            submitted = records[-1]
        else:
            submitted = next((s for s in records if s["submission_id"] == against), None)
            if submitted is None:
                raise KeyError(against)
        status = self.status(identifier)
        current = self.split(identifier)
        actuals = self.actual_orders(identifier)
        advanced = (status.get("latest_actual_month") or "") > (submitted.get("latest_actual_month") or "")
        rows = []
        for product in sorted(set(current) | set(submitted["products"])):
            before = submitted["products"].get(product, {"model": None, "months": {}})
            now_ = current.get(product, {"model": None, "months": {}})
            for month in sorted(set(before["months"]) | set(now_["months"])):
                b, n = before["months"].get(month), now_["months"].get(month)
                row = {"product": product, "month": month,
                       "before_share": b["share"] if b else None, "now_share": n["share"] if n else None,
                       "before_units": b["units"] if b else None, "now_units": n["units"] if n else None,
                       "now_is_actual": False, "by": None}
                if n is None:
                    row["now_units"] = actuals.get((product, month))
                    row["now_is_actual"] = row["now_units"] is not None
                if b is not None and row["now_units"] is not None:
                    row["difference_units"] = row["now_units"] - row["before_units"]
                else:
                    row["difference_units"] = None
                if (b is not None and n is not None and abs(b["units"] - n["units"]) < .5
                        and abs(b["share"] - n["share"]) < .005):
                    continue
                if n is not None and n["overridden"] and (b is None or b.get("override") != n["override"]):
                    row["reason"], row["by"] = "override", n["override"]["by"]
                elif row["now_is_actual"] or (advanced and (b is None or n is None)):
                    row["reason"] = "new_actuals"
                elif before["model"] != now_["model"]:
                    row["reason"] = "method_change"
                elif advanced:
                    row["reason"] = "new_actuals"
                else:
                    row["reason"] = "assumption_change"
                rows.append(row)
        return rows

    def actual_orders(self, identifier):
        """Actual monthly orders per product known to this run, keyed by (product, YYYY-MM)."""
        status = self.status(identifier)
        data, _, meta = self.dataset(status["dataset_id"], status.get("as_of"))
        if meta.get("source") == SOURCE_TAG:
            monthly = self.workbook_rows(status.get("as_of")).monthly
            totals = monthly.loc[monthly.brand.isin(list(data.products))].groupby(["brand", "date"]).sell_in.sum()
            return {(b, d.strftime("%Y-%m")): float(v) for (b, d), v in totals.items()}
        if data.frequency != "monthly":
            return {}
        return {(p, d.strftime("%Y-%m")): float(v) for p, f in data.products.items() for d, v in f.sell_in.items()}

    def workbook_run(self, identifier):
        """Completed workbook run status, its products and the workbook data cut at its as_of."""
        status = self.status(identifier)
        if status["status"] != "completed":
            raise OutputUnavailable(self.unavailable_reason(status))
        data, _, meta = self.dataset(status["dataset_id"], status.get("as_of"))
        if meta.get("source") != SOURCE_TAG:
            raise OutputUnavailable("Available only for runs on the source workbooks")
        return status, sorted(data.products), self.workbook_rows(status.get("as_of"))

    def arrived(self, identifier, previous_run_id=None, product=None):
        from . import channel
        status, products, real = self.workbook_run(identifier)
        if product is not None:
            if product not in products:
                raise UnknownProduct(product)
            products = [product]
        latest = pd.Period(status["latest_actual_month"], freq="M")
        if previous_run_id is None:
            months = [latest]
        else:
            previous = self.status(previous_run_id)
            first = pd.Period(previous["latest_actual_month"], freq="M") + 1
            months = list(pd.period_range(first, latest, freq="M")) if first <= latest else []
        return channel.arrived(real, products, [str(m) for m in months])

    def miss(self, identifier, product, month=None):
        from . import channel
        status, products, real = self.workbook_run(identifier)
        if product not in products:
            raise UnknownProduct(product)
        month = month or status["latest_actual_month"]
        if channel.parse_month(month) > pd.Period(status["latest_actual_month"], freq="M"):
            raise ValueError(f"month {month} is after this run's latest actual month "
                             f"{status['latest_actual_month']}")
        return channel.miss(real, product, month)

    def commentary(self, identifier, product, month=None, annual_total=100000000, regenerate=False,
                   month_context=None):
        context = None
        if month_context is not None:
            wanted = month_context.get("month") if isinstance(month_context, dict) else month_context
            if not isinstance(wanted, str):
                raise ValueError("month_context needs a month as YYYY-MM")
            context = self.miss(identifier, product, wanted)
        facts = llm.build_facts(self.outputs(identifier), product, month, annual_total, context)
        key = hashlib.sha256((json.dumps(facts, sort_keys=True) + llm.PROMPT_VERSION).encode()).hexdigest()
        if not regenerate:
            with self.commentary_lock:
                cached = self.commentary_cache.get(key)
            if cached is not None:
                return {**cached, "facts": facts, "cached": True}
        result = {
            **llm.generate(facts),
            "facts": facts,
            "cached": False,
            "note": "Written from the tool's own numbers. Event effects are associations, not causes. Edit before use.",
        }
        with self.commentary_lock:
            if result["source"] != "template":
                self.commentary_cache[key] = result
            else:
                self.commentary_cache.pop(key, None)
        return result

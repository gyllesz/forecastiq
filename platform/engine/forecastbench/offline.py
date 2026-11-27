"""Exercise every adapter with HF offline mode and blocked Internet sockets."""
from contextlib import contextmanager
import json
import os
import socket
import time


@contextmanager
def network_disabled():
    keys = ["HF_HUB_OFFLINE", "TRANSFORMERS_OFFLINE", "FORECASTBENCH_OFFLINE"]
    previous = {key: os.environ.get(key) for key in keys}
    for key in keys:
        os.environ[key] = "1"
    original_connect = socket.socket.connect
    original_connect_ex = socket.socket.connect_ex
    original_create = socket.create_connection
    original_dns = socket.getaddrinfo

    def blocked(*args, **kwargs):
        raise OSError("Network disabled for offline verification")

    def connect(sock, address):
        if sock.family in {socket.AF_INET, socket.AF_INET6}:
            return blocked()
        return original_connect(sock, address)

    def connect_ex(sock, address):
        if sock.family in {socket.AF_INET, socket.AF_INET6}:
            return blocked()
        return original_connect_ex(sock, address)

    socket.socket.connect = connect
    socket.socket.connect_ex = connect_ex
    socket.create_connection = blocked
    socket.getaddrinfo = blocked
    try:
        yield
    finally:
        socket.socket.connect = original_connect
        socket.socket.connect_ex = original_connect_ex
        socket.create_connection = original_create
        socket.getaddrinfo = original_dns
        for key, value in previous.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value


def check_offline(output=None):
    import pandas as pd
    from . import ROOT, generate_synthetic, make_future, models, safe_forecast
    from .runtime import close_workers
    close_workers()
    raw, calendar = generate_synthetic("monthly")
    frame = raw.query("product == 'Product A'").set_index("date")
    frame = frame[["sell_in", "sell_out", "soh", "price_cut", "eofy", "december"]].rename(
        columns={c: "event_" + c for c in ["price_cut", "eofy", "december"]})
    calendar = calendar.set_index("date").rename(
        columns={c: "event_" + c for c in ["price_cut", "eofy", "december"]})
    future = make_future(frame, pd.date_range("2026-01-01", periods=3, freq="MS"), "monthly", calendar)
    records = []
    with network_disabled():
        for name, model in models().items():
            training, covariates, frequency = frame, future, "monthly"
            if name == "flow_damped":
                training = pd.DataFrame(
                    {"sell_in": 90.0, "sell_out": 100.0, "doh": 30.0, "soh": 120.0},
                    index=pd.date_range("2024-01-01", periods=18, freq="MS"))
                covariates = pd.DataFrame(index=pd.date_range("2025-07-01", periods=3, freq="MS"))
            if name == "purchase_cycle":
                w, _ = generate_synthetic("weekly")
                training = w.query("product == 'Product A'").set_index("date")[["sell_in"]]
                training["customer_probe"] = training.sell_in
                covariates = make_future(training, pd.date_range("2026-01-04", periods=12, freq="W-SUN"), "weekly")
                frequency = "weekly"
            started = time.perf_counter()
            result = safe_forecast(model, training, covariates, frequency, timeout=90)
            records.append({"model": name, "status": "FAIL" if result.skipped else "PASS",
                            "seconds": time.perf_counter()-started, "reason": result.reason})
            print(f"{name}: {records[-1]['status']} ({records[-1]['seconds']:.2f}s) {result.reason}", flush=True)
        close_workers()
    target = output or ROOT / "models" / "offline-check.json"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps({"HF_HUB_OFFLINE": "1", "internet_sockets": "blocked",
                                 "checks": records}, indent=2))
    return 0 if all(r["status"] == "PASS" for r in records) else 2

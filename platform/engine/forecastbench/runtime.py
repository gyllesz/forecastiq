"""Persistent spawned workers isolate native libraries and bound model latency."""
import atexit
import multiprocessing as mp
# Register multiprocessing cleanup before our later atexit handler, so our
# handler can stop workers normally before Python terminates daemon processes.
import multiprocessing.util
import os

_WORKERS = {}


def _worker(connection, model):
    from .models import _forecast_in_process
    from contextlib import nullcontext
    from .offline import network_disabled
    try:
        with network_disabled() if os.environ.get("FORECASTBENCH_OFFLINE") == "1" else nullcontext():
            while True:
                request = connection.recv()
                if request is None:
                    return
                connection.send(_forecast_in_process(model, *request))
    except EOFError:
        return
    finally:
        connection.close()


def _discard(key):
    entry = _WORKERS.pop(key, None)
    if entry is None:
        return
    process, connection = entry
    connection.close()
    if process.is_alive():
        process.terminate()
    process.join(timeout=1)
    if process.is_alive():
        process.kill()
        process.join(timeout=1)


def isolated_forecast(model, train, future, frequency, timeout=None):
    from .models import Forecast
    key = (type(model).__module__, type(model).__qualname__, model.name)
    timeout = float(timeout if timeout is not None else os.environ.get("FORECASTBENCH_MODEL_TIMEOUT", "60"))
    if timeout <= 0:
        return Forecast(reason="Model timeout must be positive")
    try:
        if key not in _WORKERS:
            context = mp.get_context("spawn")
            parent, child = context.Pipe()
            process = context.Process(target=_worker, args=(child, model), daemon=True)
            try:
                process.start()
            except Exception:
                parent.close()
                child.close()
                raise
            child.close()
            _WORKERS[key] = (process, parent)
        process, connection = _WORKERS[key]
        connection.send((train, future, frequency))
        if not connection.poll(timeout):
            reason = f"Model worker exceeded {timeout:g}s per forecast"
            _discard(key)
            return Forecast(reason=reason)
        try:
            return connection.recv()
        except EOFError:
            process.join(timeout=1)
            reason = f"Model worker exited with code {process.exitcode}"
            _discard(key)
            return Forecast(reason=reason)
    except Exception as exc:
        _discard(key)
        return Forecast(reason=f"Model worker error: {type(exc).__name__}: {exc}")


def close_workers():
    keys = list(_WORKERS)
    for key in keys:
        process, connection = _WORKERS[key]
        try:
            connection.send(None)
        except (EOFError, OSError):
            pass
    for key in keys:
        process, _ = _WORKERS[key]
        process.join(timeout=2)
        _discard(key)


atexit.register(close_workers)

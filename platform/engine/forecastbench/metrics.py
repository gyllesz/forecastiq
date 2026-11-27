"""Prometheus metrics: request count and latency per route, and how long forecasts take.

One registry per app (not the global default), so building the app twice in tests does not
register the same metric twice.
"""
from prometheus_client import CollectorRegistry, Counter, Gauge, Histogram, generate_latest, CONTENT_TYPE_LATEST

# Forecast runs take seconds to minutes, so the buckets reach much further than a web request's.
REQUEST_BUCKETS = (0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30)
FORECAST_BUCKETS = (0.5, 1, 2, 5, 10, 20, 40, 80, 160, 320)


class Metrics:
    def __init__(self):
        self.registry = CollectorRegistry()
        self.requests = Counter("forecastiq_http_requests_total", "HTTP requests handled",
                                ["method", "path", "status"], registry=self.registry)
        self.latency = Histogram("forecastiq_http_request_duration_seconds", "HTTP request latency",
                                 ["method", "path"], buckets=REQUEST_BUCKETS, registry=self.registry)
        self.forecast_duration = Histogram("forecastiq_forecast_duration_seconds",
                                           "Wall time of one forecast run (backtest plus forward forecast)",
                                           buckets=FORECAST_BUCKETS, registry=self.registry)
        self.forecast_runs = Counter("forecastiq_forecast_runs_total", "Forecast runs finished",
                                     ["status"], registry=self.registry)
        self.in_progress = Gauge("forecastiq_runs_in_progress", "Forecast runs executing now",
                                 registry=self.registry)

    def observe_request(self, method, path, status, seconds):
        self.requests.labels(method, path, str(status)).inc()
        self.latency.labels(method, path).observe(seconds)

    def render(self):
        return generate_latest(self.registry), CONTENT_TYPE_LATEST

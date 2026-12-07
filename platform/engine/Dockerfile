# syntax=docker/dockerfile:1
# Engine image. requirements.txt is a hash-locked file made from requirements.in
# (uv pip compile --universal --python-version 3.11 --generate-hashes); base image pinned by digest.
# Stage 1 installs the Python packages into a folder; stage 2 copies only that
# folder and the source into a slim base, so compilers and pip caches never ship.

FROM python:3.15-slim@sha256:08a4c22c92b79ec821a7ad49768480039ee5b7accac3955228e75366e30abc8e AS build
WORKDIR /build
COPY requirements.txt .
RUN pip install --no-cache-dir --require-hashes --prefix=/install -r requirements.txt \
 && find /install -type d \( -name tests -o -name __pycache__ \) -prune -exec rm -rf {} +

FROM python:3.15-slim@sha256:08a4c22c92b79ec821a7ad49768480039ee5b7accac3955228e75366e30abc8e AS runtime
# lightgbm needs the OpenMP runtime; nothing else is installed from apt.
RUN apt-get update \
 && apt-get install -y --no-install-recommends libgomp1 \
 && rm -rf /var/lib/apt/lists/* \
 && useradd --system --uid 10001 --create-home --home-dir /home/app app
COPY --from=build /install /usr/local
WORKDIR /app
COPY --chown=app:app api.py bench.py method_selection.json ./
COPY --chown=app:app forecastbench ./forecastbench
COPY --chown=app:app loaders ./loaders
COPY --chown=app:app data ./data
# The engine writes caches and run results under /app; give that folder to the app user only.
RUN mkdir -p results/api .cache models && chown -R app:app /app
ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    FORECASTIQ_DATA_DIR=/app/data \
    FORECASTBENCH_API_DIR=/app/results/api \
    HF_HUB_OFFLINE=1 \
    FORECASTBENCH_OFFLINE=1
USER app
EXPOSE 8000
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 \
  CMD ["python", "-c", "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/healthz', timeout=2).status == 200 else 1)"]
# One worker: runs are queued in-process (one thread), so more workers would split that queue.
CMD ["uvicorn", "api:app", "--host", "0.0.0.0", "--port", "8000"]

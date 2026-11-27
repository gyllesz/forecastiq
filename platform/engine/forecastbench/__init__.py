"""Public API and project-local caches, configured before third-party imports."""
import os
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
for key, relative in {
    "HF_HOME": "models/hf",
    "HF_HUB_CACHE": "models/hf/hub",
    "HF_XET_CACHE": "models/hf/xet",
    "TORCH_HOME": "models/torch",
    "MPLCONFIGDIR": ".cache/matplotlib",
    "XDG_CACHE_HOME": ".cache",
    "TMPDIR": ".cache/tmp",
}.items():
    path = ROOT / relative
    path.mkdir(parents=True, exist_ok=True)
    os.environ[key] = str(path)
os.environ["HF_HUB_DISABLE_TELEMETRY"] = "1"
os.environ["TOKENIZERS_PARALLELISM"] = "false"
os.environ["MPLBACKEND"] = "Agg"
tempfile.tempdir = os.environ["TMPDIR"]

from .data import load_csv, stock_identity, make_future, monthly_phasing, load_calendar
from .synthetic import generate_synthetic
from .models import models, safe_forecast, Forecast, resolve, known
from .evaluation import backtest, metrics

from dataclasses import dataclass
import time

import numpy as np
import pandas as pd

from .data import make_future
from .models import models, resolve, safe_forecast, season_length


def metrics(actual, predicted, training, season):
    actual, predicted, training = [np.asarray(v, dtype=float) for v in (actual, predicted, training)]
    error = predicted - actual
    nonzero = np.abs(actual) > 1e-8
    scale = np.mean(np.abs(training[season:] - training[:-season])) if len(training) > season else np.nan
    denominator = np.abs(actual).sum()
    return {
        "mae": float(np.abs(error).mean()),
        "rmse": float(np.sqrt(np.square(error).mean())),
        "mape": float(np.mean(np.abs(error[nonzero] / actual[nonzero])) * 100) if nonzero.any() else np.nan,
        "wape": float(np.abs(error).sum() / denominator * 100) if denominator > 1e-8 else np.nan,
        "mase": float(np.abs(error).mean() / scale) if np.isfinite(scale) and scale > 1e-8 else np.nan,
        "bias": float(error.mean()),
    }


@dataclass
class Backtest:
    ranking: pd.DataFrame
    predictions: pd.DataFrame
    skips: pd.DataFrame
    notes: list[str]


def backtest(frame, frequency, names=None, *, horizon=None, min_train=None, step=None,
             calendar=None, rank_by="wape"):
    season = season_length(frequency)
    horizon = horizon if horizon is not None else (3 if frequency == "monthly" else 12)
    min_train = min_train if min_train is not None else 2 * season
    step = step if step is not None else horizon
    if min(horizon, min_train, step) < 1:
        raise ValueError("Horizon, min-train and step must be positive")
    if rank_by not in {"mae", "rmse", "mape", "wape", "mase", "bias"}:
        raise ValueError(f"Unknown ranking metric {rank_by}")
    origins = list(range(min_train, len(frame) - horizon + 1, step))
    if not origins:
        raise ValueError(f"No complete backtest folds: need {min_train + horizon} rows, got {len(frame)}")
    registry = models()
    candidates = [resolve(n) if isinstance(n, str) else n for n in (names or list(registry))]
    predictions, skips, notes, ranking = [], [], [], []
    for model in candidates:
        started = time.perf_counter()
        model_rows, scaled_errors, failed = [], [], False
        for origin in origins:
            train = frame.iloc[:origin].copy()
            dates = frame.index[origin:origin + horizon]
            future = make_future(train, dates, frequency, calendar)
            result = safe_forecast(model, train, future, frequency)
            if result.skipped:
                skips.append({"model": model.name, "stage": "backtest", "origin": train.index[-1],
                              "reason": result.reason})
                failed = True
                break
            notes.extend(f"{model.name}: {n}" for n in result.notes)
            actual = frame.sell_in.iloc[origin:origin + horizon].to_numpy()
            scale = np.mean(np.abs(train.sell_in.to_numpy()[season:] - train.sell_in.to_numpy()[:-season]))
            scaled_errors.extend(np.abs(result.values - actual) / scale if scale > 1e-8 else [np.nan] * horizon)
            for lead, (date, truth, prediction) in enumerate(zip(dates, actual, result.values), start=1):
                model_rows.append({"model": model.name, "origin": train.index[-1], "date": date, "lead": lead,
                                   "actual": truth, "predicted": prediction, "train_points": origin,
                                   "lower": max(0, min(prediction, result.lower[lead-1]))
                                   if len(result.lower) == horizon else np.nan,
                                   "upper": max(prediction, result.upper[lead-1])
                                   if len(result.upper) == horizon else np.nan})
        predictions.extend(model_rows)
        # Partial models cannot benefit from a smaller/easier evaluation window.
        if not failed:
            scored = pd.DataFrame(model_rows)
            scores = metrics(scored.actual, scored.predicted, frame.sell_in.iloc[:min_train], season)
            scores["mase"] = float(np.mean(scaled_errors))
            if not np.isfinite(scores[rank_by]):
                skips.append({"model": model.name, "stage": "ranking", "origin": "",
                              "reason": f"{rank_by} is undefined for this evaluation window",
                              "runtime_seconds": time.perf_counter() - started})
                continue
            ranking.append({"model": model.name, **scores, "folds": len(origins), "points": len(scored),
                            "runtime_seconds": time.perf_counter() - started})
        if failed:
            skips[-1]["runtime_seconds"] = time.perf_counter() - started
    rank = pd.DataFrame(ranking, columns=["model", "mae", "rmse", "mape", "wape", "mase", "bias", "folds", "points",
                                         "runtime_seconds"])
    if len(rank):
        # Bias is ranked by absolute size; its sign remains in the saved table.
        rank = rank.sort_values(rank_by, key=np.abs if rank_by == "bias" else None,
                                na_position="last").reset_index(drop=True)
        rank.insert(0, "rank", np.arange(1, len(rank) + 1))
    pred = pd.DataFrame(predictions, columns=["model", "origin", "date", "lead", "actual", "predicted",
                                              "train_points", "lower", "upper"])
    skipped = pd.DataFrame(skips, columns=["model", "stage", "origin", "reason", "runtime_seconds"])
    return Backtest(rank, pred, skipped, sorted(set(notes)))

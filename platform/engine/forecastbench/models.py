"""All candidates implement forecast(train, future_covariates, frequency)."""
from dataclasses import dataclass, field
from functools import lru_cache
import logging
import re
import warnings

import numpy as np
import pandas as pd

from . import ROOT
from .data import seasonal_projection, stock_identity


class SkipModel(ValueError):
    pass


@dataclass
class Forecast:
    values: np.ndarray = field(default_factory=lambda: np.array([], dtype=float))
    drivers: pd.DataFrame = field(default_factory=pd.DataFrame)
    reason: str = ""
    notes: list[str] = field(default_factory=list)
    lower: np.ndarray = field(default_factory=lambda: np.array([], dtype=float))
    upper: np.ndarray = field(default_factory=lambda: np.array([], dtype=float))

    @property
    def skipped(self):
        return bool(self.reason)


def safe_forecast(model, train, future, frequency, *, timeout=None):
    from .runtime import isolated_forecast
    return isolated_forecast(model, train, future, frequency, timeout)


def _forecast_in_process(model, train, future, frequency):
    try:
        if len(train) < 3:
            raise SkipModel("At least three training observations are needed")
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            result = model.forecast(train.copy(), future.copy(), frequency)
        if result.skipped:
            return result
        values = np.asarray(result.values, dtype=float).reshape(-1)
        if len(values) != len(future) or not np.isfinite(values).all():
            raise SkipModel("Forecast has wrong length or nonfinite values")
        result.values = np.maximum(values, 0)
        result.notes.extend(sorted(set(str(w.message) for w in caught)))
        return result
    except Exception as exc:
        return Forecast(reason=f"{type(exc).__name__}: {exc}")


def season_length(frequency):
    return 12 if frequency == "monthly" else 52


class SeasonalNaive:
    name = "seasonal_naive"

    def forecast(self, train, future, frequency):
        season = season_length(frequency)
        if len(train) < season:
            raise SkipModel(f"Seasonal naive requires at least {season} points")
        return Forecast(seasonal_projection(train.sell_in, len(future), season))


class ETS:
    name = "ets"

    def forecast(self, train, future, frequency):
        from statsmodels.tsa.holtwinters import ExponentialSmoothing
        season = season_length(frequency)
        if len(train) < 2 * season:
            raise SkipModel(f"Seasonal ETS requires {2 * season} points")
        fit = ExponentialSmoothing(train.sell_in.to_numpy(), trend="add",
                                   damped_trend=True, seasonal="add",
                                   seasonal_periods=season).fit(optimized=True)
        return Forecast(fit.forecast(len(future)))


class SARIMAX:
    name = "sarimax"

    def forecast(self, train, future, frequency):
        from statsmodels.tsa.statespace.sarimax import SARIMAX as SM
        season = season_length(frequency)
        if len(train) < season + 6:
            raise SkipModel(f"SARIMAX requires at least {season + 6} points")
        cols = [c for c in train if (c in {"sell_out", "soh", "doh"} or c.startswith("event_"))
                and c in future and train[c].notna().all() and train[c].std() > 1e-8]
        x, xf = None, None
        if cols:
            # Lag stock to use opening rather than closing inventory. At prediction
            # time stock is carried forward, so no held-out snapshot enters the fit.
            x, xf = train[cols].copy(), future[cols].copy()
            if "soh" in cols:
                x["soh"] = train.soh.shift(1)
                x.iloc[0, x.columns.get_loc("soh")] = train.soh.iloc[0]
            center, scale = x.mean(), x.std().replace(0, 1)
            x, xf = (x - center) / scale, (xf - center) / scale
        fit = SM(train.sell_in.to_numpy(), exog=None if x is None else x.to_numpy(),
                 order=(1, 0, 0), seasonal_order=(1, 0, 0, season), trend="c",
                 enforce_stationarity=False, enforce_invertibility=False).fit(disp=False, maxiter=80)
        if not fit.mle_retvals.get("converged", True):
            raise SkipModel("SARIMAX optimizer did not converge in 80 iterations")
        return Forecast(fit.forecast(len(future), exog=None if xf is None else xf.to_numpy()))


def cover_features(index, event_frame, frequency):
    matrix = [np.ones(len(index))]
    labels = ["usual_target"]
    offsets = [-1, 0, 1] if frequency == "monthly" else [-2, -1, 0, 1, 2, 3, 4]
    for column in event_frame:
        for offset in offsets:
            shifted = (pd.DatetimeIndex(index) + pd.DateOffset(months=offset) if frequency == "monthly"
                       else pd.DatetimeIndex(index) + pd.Timedelta(weeks=offset))
            matrix.append(event_frame[column].reindex(shifted).fillna(0).to_numpy(dtype=float))
            labels.append(f"{column}@{offset:+}")
    return np.column_stack(matrix), labels


class Flow:
    name = "flow"

    def forecast(self, train, future, frequency):
        estimated = "doh" in train
        if estimated:
            if train[["sell_out", "doh", "soh"]].iloc[-1].isna().any():
                raise SkipModel("FLOW needs complete inventory at the latest training period")
            complete = train[["sell_out", "doh", "soh"]].notna().all(axis=1)
            train = train.loc[complete.idxmax():]
            if train[["sell_out", "doh", "soh"]].isna().any().any():
                raise SkipModel("FLOW needs contiguous complete DOH/sell-out history")
        if not {"sell_out", "soh"} <= set(train):
            raise SkipModel("FLOW needs both sell-out and end-of-period SOH in compatible units")
        season = season_length(frequency)
        if len(train) < season:
            raise SkipModel(f"FLOW requires at least {season} points")
        if (train.sell_out <= 0).any():
            raise SkipModel("FLOW needs positive sell-out to estimate weeks of cover")
        residual = stock_identity(train)
        if not estimated and len(residual) and residual.abs().max() > max(1, train.sell_out.median() * .02):
            raise SkipModel("SOH fails stock identity; reconcile units, returns, or missing flows")
        weeks = 52 / 12 if frequency == "monthly" else 1.0
        observed_cover = (train.doh.to_numpy() / 7 if estimated
                          else train.soh.to_numpy() / (train.sell_out.to_numpy() / weeks))
        event_columns = sorted(c for c in set(train) | set(future) if c.startswith("event_"))
        event_frame = pd.concat([train.reindex(columns=event_columns),
                                 future.reindex(columns=event_columns)]).fillna(0)
        calendar = future.attrs.get("calendar")
        if calendar is not None:
            # Only known schedule information may extend past the requested horizon.
            event_frame = calendar.reindex(columns=event_columns, fill_value=0).combine_first(event_frame)
        x, labels = cover_features(train.index, event_frame, frequency)
        xf, _ = cover_features(future.index, event_frame, frequency)
        penalty = np.eye(x.shape[1]) * .01
        penalty[0, 0] = 0
        coefficients = np.linalg.solve(x.T @ x + penalty, x.T @ observed_cover)
        cover = np.maximum(xf @ coefficients, .1)
        demand = seasonal_projection(train.sell_out, len(future), season, trend=True)
        stock = float(train.soh.iloc[-1])
        orders, drivers = [], []
        for date, sell_out, target_cover in zip(future.index, demand, cover):
            days = date.days_in_month if estimated and frequency == "monthly" else weeks * 7
            target = target_cover * 7 * sell_out / days
            opening = stock
            order = max(0, sell_out + target - opening)
            stock = opening + order - sell_out
            orders.append(order)
            drivers.append({"date": date, "sell_out": sell_out, "opening_stock": opening,
                            "target_stock": target, "projected_stock": stock,
                            "stock_adjustment": order - sell_out, "target_cover_weeks": target_cover,
                            "opening_cover_weeks": opening / max(sell_out * 7 / days, 1e-8),
                            "usual_cover_weeks": coefficients[0]})
        result = Forecast(np.array(orders), pd.DataFrame(drivers).set_index("date"))
        result.notes.append("Target cover estimated from historical SOH/sell-out with event leads/lags; "
                            "sell-out repeats the latest season with historical annual growth.")
        if estimated:
            result.notes.append("DOH is cover, not measured inventory. Stock estimated as DOH x "
                                "monthly sell-out / calendar days; accounting identity is not asserted.")
        return result


class FlowDamped:
    name = "flow_damped"

    def forecast(self, train, future, frequency):
        columns = ["sell_out", "doh", "soh"]
        if frequency != "monthly" or not set(columns) <= set(train):
            raise SkipModel("Damped FLOW needs monthly sell-out, DOH and SOH")
        complete = train[columns].dropna()
        if len(complete) < 6:
            raise SkipModel("Damped FLOW requires at least 6 complete monthly rows")
        if complete.index[-1] != train.index[-1]:
            raise SkipModel("Damped FLOW needs complete inventory at the latest training month")
        if not complete.index.equals(pd.date_range(complete.index[0], complete.index[-1], freq="MS")):
            raise SkipModel("Damped FLOW needs contiguous complete monthly history")
        demand = float(complete.sell_out.tail(3).mean())
        target_doh = float(complete.doh.median())
        stock = float(complete.soh.iloc[-1])
        orders, drivers = [], []
        for date in future.index:
            target = target_doh * demand / date.days_in_month
            opening = stock
            order = max(0.0, demand + 0.25 * (target - opening))
            stock = opening + order - demand
            orders.append(order)
            drivers.append({"date": date, "sell_out": demand, "opening_stock": opening,
                            "target_stock": target, "projected_stock": stock,
                            "stock_adjustment": order - demand, "target_cover_weeks": target_doh / 7,
                            "opening_cover_weeks": opening / (demand * 7 / date.days_in_month),
                            "usual_cover_weeks": target_doh / 7})
        return Forecast(np.array(orders), pd.DataFrame(drivers).set_index("date"),
                        notes=["Demand is the latest 3-month pharmacy-sales mean; "
                               "25% of the stock gap is corrected each month."])


class ProphetModel:
    name = "prophet"

    def forecast(self, train, future, frequency):
        from prophet import Prophet
        if len(train) < 18:
            raise SkipModel("Prophet requires at least 18 points")
        logging.getLogger("cmdstanpy").setLevel(logging.WARNING)
        holidays = []
        event_columns = sorted(c for c in set(train) | set(future) if c.startswith("event_"))
        event_frame = pd.concat([train.reindex(columns=event_columns),
                                 future.reindex(columns=event_columns)]).fillna(0)
        for column in event_columns:
            for date in event_frame.index[event_frame[column] > 0]:
                holidays.append({"ds": date, "holiday": column})
        fit = Prophet(yearly_seasonality=3, weekly_seasonality=False, daily_seasonality=False,
                      n_changepoints=3, holidays=pd.DataFrame(holidays) if holidays else None)
        fit.fit(pd.DataFrame({"ds": train.index, "y": train.sell_in.to_numpy()}), seed=42)
        return Forecast(fit.predict(pd.DataFrame({"ds": future.index})).yhat.to_numpy())


def lag_features(values, dates, season):
    y = pd.Series(values)
    frame = pd.DataFrame({"lag_1": y.shift(1), "lag_2": y.shift(2),
                          "lag_season": y.shift(season), "mean_3": y.shift(1).rolling(3).mean()})
    dates = pd.DatetimeIndex(dates)
    frame["month_sin"] = np.sin(2 * np.pi * dates.month / 12)
    frame["month_cos"] = np.cos(2 * np.pi * dates.month / 12)
    frame["week_sin"] = np.sin(2 * np.pi * dates.dayofyear / 365.25)
    frame["week_cos"] = np.cos(2 * np.pi * dates.dayofyear / 365.25)
    frame["trend"] = np.arange(len(dates))
    return frame


class LightGBM:
    name = "lightgbm"

    def forecast(self, train, future, frequency):
        season = season_length(frequency)
        if len(train) - season < 24:
            raise SkipModel(f"LightGBM needs at least {season + 24} points (24 usable lag rows)")
        local_omp = ROOT / "models" / "runtime" / "libomp.dylib"
        if local_omp.exists():
            import ctypes
            ctypes.CDLL(str(local_omp), mode=ctypes.RTLD_GLOBAL)
        from lightgbm import Dataset, train as fit_booster
        values = train.sell_in.to_list()
        dates = train.index
        features = lag_features(values, dates, season)
        cols = [c for c in train if c.startswith("event_")]
        for c in cols:
            features[c] = train[c].to_numpy()
        valid = features.notna().all(axis=1)
        fit = fit_booster({"objective": "regression", "num_leaves": 7,
                          "min_data_in_leaf": 5, "learning_rate": .05,
                          "verbosity": -1, "num_threads": 1, "seed": 42},
                         Dataset(features.loc[valid], label=train.sell_in.to_numpy()[valid]),
                         num_boost_round=80)
        predictions = []
        for date, row in future.iterrows():
            dates = dates.append(pd.DatetimeIndex([date]))
            next_features = lag_features(values + [np.nan], dates, season).iloc[[-1]]
            for c in cols:
                next_features[c] = float(row.get(c, 0))
            value = max(0, float(fit.predict(next_features)[0]))
            values.append(value)
            predictions.append(value)
        return Forecast(np.array(predictions))


@lru_cache(maxsize=2)
def foundation_pipeline(name):
    import torch
    torch.set_num_threads(2)
    if name == "chronos":
        from chronos import Chronos2Pipeline
        return Chronos2Pipeline.from_pretrained(str(ROOT / "models" / "chronos-2"),
                                                   device_map="cpu", dtype=torch.float32,
                                                   local_files_only=True)
    import timesfm
    pipeline = timesfm.TimesFM_2p5_200M_torch.from_pretrained(
        str(ROOT / "models" / "timesfm-2.5-200m"), torch_compile=False, local_files_only=True)
    if pipeline.model.device.type != "cpu":
        raise SkipModel("TimesFM CPU was requested but the library selected another device")
    pipeline.compile(timesfm.ForecastConfig(max_context=512, max_horizon=128,
                                            per_core_batch_size=1, normalize_inputs=True,
                                            use_continuous_quantile_head=True))
    return pipeline


class Foundation:
    def __init__(self, name):
        self.name = name

    def forecast(self, train, future, frequency):
        base = "chronos" if self.name.startswith("chronos") else self.name
        path = ROOT / "models" / ("chronos-2" if base == "chronos" else "timesfm-2.5-200m")
        if not (path / "model.safetensors").is_file():
            raise SkipModel(f"Local {self.name} weights absent; run uv run python prepare_models.py"
                            + (" --timesfm" if self.name == "timesfm" else ""))
        pipeline = foundation_pipeline(base)
        if base == "chronos":
            cols = ["sell_in"]
            known = []
            if self.name == "chronos_covariates":
                cols += [c for c in train if c in {"sell_out", "soh", "doh"} or c.startswith("event_")]
                known = [c for c in cols if c.startswith("event_") and c in future]
            context = train[cols].rename_axis("timestamp").reset_index().assign(item_id="series")
            scheduled = future[known].rename_axis("timestamp").reset_index().assign(item_id="series")
            prediction = pipeline.predict_df(context, future_df=scheduled if known else None,
                                             target="sell_in", prediction_length=len(future),
                                             quantile_levels=[.1, .5, .9],
                                             freq="MS" if frequency == "monthly" else "7D")
            return Forecast(prediction["0.5"].to_numpy(), lower=prediction["0.1"].to_numpy(),
                            upper=prediction["0.9"].to_numpy())
        else:
            values = pipeline.forecast(horizon=len(future),
                                       inputs=[train.sell_in.to_numpy(dtype=np.float32)])[0][0]
        return Forecast(np.asarray(values))


class StatsForecastModel:
    def __init__(self, name):
        self.name = name

    def forecast(self, train, future, frequency):
        from statsforecast.models import AutoETS, AutoARIMA, MSTL, SeasonalNaive as SFNaive
        season = season_length(frequency)
        if len(train) < season:
            raise SkipModel(f"{self.name} needs {season} points")
        candidates = {
            "sf_autoets": lambda: AutoETS(season_length=season, model="ZZZ"),
            "sf_autoarima": lambda: AutoARIMA(season_length=season, max_p=2, max_q=2,
                                             max_P=1, max_Q=1, stepwise=True, nmodels=20),
            "sf_mstl": lambda: MSTL(season_length=[season], trend_forecaster=AutoETS(model="ZZN")),
            "sf_seasonal_naive": lambda: SFNaive(season_length=season),
        }
        prediction = candidates[self.name]().forecast(y=train.sell_in.to_numpy(dtype=float),
                                                       h=len(future), level=[80])
        return Forecast(prediction["mean"], lower=np.asarray(prediction.get("lo-80", [])),
                        upper=np.asarray(prediction.get("hi-80", [])))


class RollingMean:
    name = "rolling_mean"

    def forecast(self, train, future, frequency):
        return Forecast(np.repeat(train.sell_in.tail(12 if frequency == "weekly" else 3).mean(), len(future)))


class FlatSplit:
    name = "flat_split"

    def forecast(self, train, future, frequency):
        if frequency == "monthly":
            return Forecast(np.repeat(train.sell_in.mean(), len(future)))
        # Estimate a monthly budget from complete historical months only.
        monthly = train.sell_in.resample("MS").sum()
        monthly = monthly.loc[(monthly.index >= train.index[0] + pd.offsets.MonthBegin(1)) &
                              (monthly.index < train.index[-1].to_period("M").to_timestamp())]
        if monthly.empty:
            raise SkipModel("Flat monthly split needs at least one complete historical month")
        level = monthly.mean()
        values = []
        for date in future.index:
            first = date.to_period("M").to_timestamp()
            # Distribute the same monthly budget over dates with this weekly anchor.
            n = sum(d.weekday() == date.weekday() for d in
                    pd.date_range(first, first + pd.offsets.MonthEnd(0), freq="D"))
            values.append(level / n)
        return Forecast(np.array(values))


class CalendarRidge:
    name = "calendar_ridge"

    def forecast(self, train, future, frequency):
        # Associations from the training window, including scheduled pre/post effects.
        events = [c for c in train if c.startswith("event_")]
        full = pd.concat([train[events], future.reindex(columns=events)]).fillna(0)
        calendar = future.attrs.get("calendar")
        if calendar is not None:
            full = calendar.reindex(columns=events).combine_first(full).fillna(0)
        x, labels = cover_features(train.index, full, frequency)
        xf, _ = cover_features(future.index, full, frequency)
        def seasonal(index):
            t = (index - train.index[0]).days.to_numpy() / 365.25
            return np.column_stack([t, np.sin(2*np.pi*t), np.cos(2*np.pi*t)])
        x = np.column_stack([x, seasonal(train.index)])
        xf = np.column_stack([xf, seasonal(future.index)])
        penalty = np.eye(x.shape[1]) * 10.
        penalty[0, 0] = 0
        coefficients = np.linalg.solve(x.T @ x + penalty, x.T @ train.sell_in.to_numpy())
        values = np.maximum(xf @ coefficients, 0)
        width = np.quantile(np.abs(train.sell_in.to_numpy() - x @ coefficients), .8)
        drivers = pd.DataFrame({"unadjusted": xf[:, [0, -3, -2, -1]] @ coefficients[[0, -3, -2, -1]]},
                               index=future.index)
        for i, label in enumerate(labels[1:], 1):
            drivers[label] = xf[:, i] * coefficients[i]
        return Forecast(values, drivers=drivers, lower=np.maximum(values - width, 0),
                        upper=values + width,
                        notes=["80% residual-based prediction bands estimated on training only; "
                               "not calibrated for future multi-step coverage. Factors are associations."])


def customer_rhythm(values):
    """A customer's 1, 2 or 4-week order cycle, from history only.

    Phase is the position in the cycle (week index from the series start, modulo the period)
    with the largest recent mean. Of the recent weeks with orders, `matched` fall on that phase.
    """
    values = np.asarray(values, dtype=float)
    best, score = 1, 0.
    for period in [2, 4]:
        if len(values) >= 4 * period and np.std(values[:-period]) and np.std(values[period:]):
            corr = np.corrcoef(values[:-period], values[period:])[0, 1]
            if corr > score + .1:
                best, score = period, corr
    recent = values[-max(12, best*4):]
    phases = np.arange(len(values)-len(recent), len(values)) % best
    means = [recent[phases == i].mean() for i in range(best)]
    phase = int(np.argmax(means))
    ordered = recent > 0
    return {"period_weeks": best, "phase": phase, "matched": int((ordered & (phases == phase)).sum()),
            "of": int(ordered.sum()), "means": [float(m) for m in means]}


class PurchaseCycle:
    name = "purchase_cycle"

    def forecast(self, train, future, frequency):
        if frequency != "weekly":
            raise SkipModel("Purchase-cycle forecast uses weekly customer order series")
        columns = [c for c in train if c.startswith("customer_")]
        if not columns:
            raise SkipModel("Purchase-cycle forecast needs customer order columns")
        prediction = np.zeros(len(future))
        for c in columns:
            values = train[c].to_numpy(dtype=float)
            rhythm = customer_rhythm(values)
            best, means = rhythm["period_weeks"], rhythm["means"]
            prediction += [means[(len(values)+i) % best] for i in range(len(future))]
        return Forecast(prediction, notes=["Customer rhythm inferred separately at each training origin."])


class AutoGluonModel:
    name = "autogluon"

    def forecast(self, train, future, frequency):
        try:
            from autogluon.timeseries import TimeSeriesDataFrame, TimeSeriesPredictor
        except ImportError as exc:
            raise SkipModel("AutoGluon not installed; uv sync --extra autogluon. " + str(exc))
        import tempfile
        import shutil
        directory = tempfile.mkdtemp(prefix="fit-", dir=ROOT / "models" / "autogluon")
        try:
            frame = train[["sell_in"]].rename_axis("timestamp").reset_index().assign(item_id="series")
            data = TimeSeriesDataFrame.from_data_frame(frame)
            predictor = TimeSeriesPredictor(path=str(__import__("pathlib").Path(directory) / "predictor"), target="sell_in",
                                           prediction_length=len(future),
                                           freq="MS" if frequency == "monthly" else "7D",
                                           verbosity=0, log_to_file=False, quantile_levels=[.1, .5, .9])
            # fast_training with a bounded local statistical pool avoids GPU/pretrained downloads.
            predictor.fit(data, presets="fast_training", time_limit=45,
                          hyperparameters={"Naive": {}, "SeasonalNaive": {}, "ETS": {}, "Theta": {}},
                          enable_ensemble=True, num_val_windows=1,
                          val_step_size=len(future), skip_model_selection=len(train) <= 2*len(future),
                          random_seed=42)
            prediction = predictor.predict(data).xs("series")
            return Forecast(prediction["mean"].to_numpy(), lower=prediction["0.1"].to_numpy(),
                            upper=prediction["0.9"].to_numpy(),
                            notes=["AutoGluon fast_training: local Naive, SeasonalNaive, ETS, Theta; 45s fit budget."])
        finally:
            shutil.rmtree(directory)


def last_values(train, k):
    if len(train) < k:
        raise SkipModel(f"Needs at least {k} periods of history, got {len(train)}")
    return train.sell_in.to_numpy(dtype=float)[-k:]


class Naive:
    """The last observed value, repeated."""
    name = "naive"

    def forecast(self, train, future, frequency):
        return Forecast(np.repeat(last_values(train, 1)[0], len(future)))


class MeanK:
    """Mean of the last k periods, repeated."""

    def __init__(self, k):
        self.k, self.name = k, f"mean_{k}"

    def forecast(self, train, future, frequency):
        return Forecast(np.repeat(last_values(train, self.k).mean(), len(future)))


class LinearlyWeightedMean:
    """Mean of the last k periods with weights 1..k, the most recent weighted highest."""

    def __init__(self, k):
        self.k, self.name = k, f"lwma_{k}"

    def forecast(self, train, future, frequency):
        weights = np.arange(1, self.k + 1, dtype=float)
        return Forecast(np.repeat(last_values(train, self.k) @ weights / weights.sum(), len(future)))


class MedianK:
    """Median of the last k periods, repeated."""

    def __init__(self, k):
        self.k, self.name = k, f"median_{k}"

    def forecast(self, train, future, frequency):
        return Forecast(np.repeat(float(np.median(last_values(train, self.k))), len(future)))


class WindowedSmoothing:
    """Smoothing fitted on the last k periods only (the method test's `_w12` variants), never below zero.
    holt, damped and ses are statsforecast AutoETS AAN, AAN damped and ANN; comb is their average."""

    def __init__(self, kind, k):
        self.kind, self.k, self.name = kind, k, f"{kind}_w{k}"

    def forecast(self, train, future, frequency):
        from statsforecast.models import AutoETS
        values = train.sell_in.to_numpy(dtype=float)[-self.k:]
        if len(values) < 4:
            raise SkipModel(f"{self.name} needs at least 4 periods")
        spec = {"ses": dict(model="ANN"), "holt": dict(model="AAN"), "damped": dict(model="AAN", damped=True)}
        kinds = ["ses", "holt", "damped"] if self.kind == "comb" else [self.kind]
        runs = [np.asarray(AutoETS(**spec[k]).forecast(y=values, h=len(future))["mean"], dtype=float) for k in kinds]
        return Forecast(np.maximum(np.mean(runs, axis=0), 0))


class EqualSplit(FlatSplit):
    """Every month gets the same level: the long-run monthly average."""
    name = "equal_split"


class LastYearShape(SeasonalNaive):
    """Repeats last year's monthly pattern at last year's level."""
    name = "last_year_shape"


def smoothing_forecast(kind, values, horizon):
    from statsmodels.tsa.holtwinters import SimpleExpSmoothing, Holt
    if kind == "ses":
        fit = SimpleExpSmoothing(values, initialization_method="estimated").fit(optimized=True)
    elif kind == "holt":
        fit = Holt(values, initialization_method="estimated").fit(optimized=True)
    else:
        fit = Holt(values, damped_trend=True, initialization_method="estimated").fit(optimized=True)
    return np.asarray(fit.forecast(horizon), dtype=float)


class Smoothing:
    """Simple (ses), linear-trend (holt) or damped-trend (damped) exponential smoothing."""

    def __init__(self, kind):
        self.name = self.kind = kind

    def forecast(self, train, future, frequency):
        return Forecast(smoothing_forecast(self.kind, train.sell_in.to_numpy(dtype=float), len(future)))


class Comb:
    """M4 Comb: the average of simple, linear-trend and damped-trend smoothing."""
    name = "comb"

    def forecast(self, train, future, frequency):
        values = train.sell_in.to_numpy(dtype=float)
        return Forecast(np.mean([smoothing_forecast(kind, values, len(future))
                                 for kind in ["ses", "holt", "damped"]], axis=0))


class Theta:
    """The Theta method: the trend line and the recent level, blended, on seasonally adjusted orders."""
    name = "theta"

    def forecast(self, train, future, frequency):
        from statsmodels.tsa.forecasting.theta import ThetaModel
        season = season_length(frequency)
        index = pd.date_range(train.index[0], periods=len(train), freq="MS" if frequency == "monthly" else "7D")
        series = pd.Series(train.sell_in.to_numpy(dtype=float), index=index)
        adjusted = len(train) >= 2 * season
        fit = ThetaModel(series, period=season if adjusted else None, deseasonalize=adjusted).fit()
        return Forecast(np.asarray(fit.forecast(len(future)), dtype=float))


class Arima:
    """Automatic non-seasonal ARIMA (StatsForecast), the usual 'arima' baseline."""
    name = "arima"

    def forecast(self, train, future, frequency):
        from statsforecast.models import AutoARIMA
        if len(train) < 8:
            raise SkipModel("ARIMA needs at least 8 periods")
        prediction = AutoARIMA(season_length=1, stepwise=True, nmodels=20).forecast(
            y=train.sell_in.to_numpy(dtype=float), h=len(future))
        return Forecast(np.asarray(prediction["mean"], dtype=float))


class Combination:
    """The mean or median of other methods' forecasts. Skips if any member skips."""

    def __init__(self, kind, members):
        self.kind, self.members = kind, list(members)
        self.name = f"{kind}({','.join(self.members)})"

    def forecast(self, train, future, frequency):
        forecasts = []
        for member in self.members:
            result = _forecast_in_process(resolve(member), train, future, frequency)
            if result.skipped:
                raise SkipModel(f"{member} could not be forecast: {result.reason}")
            forecasts.append(result.values)
        stacked = np.vstack(forecasts)
        return Forecast(np.median(stacked, axis=0) if self.kind == "median" else stacked.mean(axis=0))


FAST_MODELS = ("seasonal_naive", "rolling_mean", "flat_split", "ets", "flow", "flow_damped", "lightgbm",
               "sf_autoets", "sf_mstl", "sf_seasonal_naive", "calendar_ridge", "purchase_cycle")


def select_models(names=None, *, fast=False):
    selected = list(models()) if names is None else list(names)
    # Adapters outside the default registry (naive, mean_k, combinations...) are quick by construction.
    registered = models()
    return [n for n in selected if not fast or n in FAST_MODELS or n not in registered]


def models():
    (ROOT / "models" / "autogluon").mkdir(parents=True, exist_ok=True)
    return {m.name: m for m in [SeasonalNaive(), RollingMean(), FlatSplit(), ETS(), SARIMAX(), Flow(), FlowDamped(), ProphetModel(),
                                LightGBM(), Foundation("chronos"), Foundation("chronos_covariates"),
                                Foundation("timesfm"), AutoGluonModel(), CalendarRidge(), PurchaseCycle(),
                                *[StatsForecastModel(n) for n in
                                  ["sf_autoets", "sf_autoarima", "sf_mstl", "sf_seasonal_naive"]]]}


def extra_models():
    """Adapters named by method_selection.json. Not part of the default candidate set."""
    return {m.name: m for m in [Naive(), EqualSplit(), LastYearShape(), Smoothing("ses"), Smoothing("holt"),
                                Smoothing("damped"), Theta(), Arima(), Comb()]}


COMBINATION = re.compile(r"^(mean|median)\(([^()]+)\)$")


def split_ids(text):
    """Split 'a,b,median(c,d)' on commas outside parentheses."""
    parts, depth, current = [], 0, ""
    for char in text:
        depth += (char == "(") - (char == ")")
        if char == "," and depth == 0:
            parts.append(current)
            current = ""
        else:
            current += char
    return parts + [current]


def canonical_id(identifier):
    """The id with no stray spaces, so 'median(a, b)' and 'median(a,b)' are one method."""
    match = COMBINATION.match(identifier)
    if match:
        return f"{match.group(1)}({','.join(m.strip() for m in match.group(2).split(','))})"
    return identifier


@lru_cache(maxsize=256)
def parametric(identifier):
    if match := re.fullmatch(r"mean_([1-9]\d*)", identifier):
        return MeanK(int(match.group(1)))
    if match := re.fullmatch(r"lwma_([1-9]\d*)", identifier):
        return LinearlyWeightedMean(int(match.group(1)))
    if match := re.fullmatch(r"median_([1-9]\d*)", identifier):
        return MedianK(int(match.group(1)))
    if match := re.fullmatch(r"(ses|holt|damped|comb)_w([1-9]\d*)", identifier):
        return WindowedSmoothing(match.group(1), int(match.group(2)))
    if match := COMBINATION.match(identifier):
        members = match.group(2).split(",")
        if len(members) < 2 or any(m != m.strip() or not m for m in members):
            raise ValueError(f"A combination needs two or more method ids, got {identifier!r}")
        for member in members:
            if COMBINATION.match(member) or not known(member):
                raise ValueError(f"Unknown or nested method {member!r} in {identifier!r}")
        return Combination(match.group(1), members)
    raise ValueError(f"Unknown model {identifier!r}")


def resolve(identifier):
    """Model for any known id: a registered model, a method-selection adapter, mean_k, lwma_k or a combination."""
    registry = models()
    if identifier in registry:
        return registry[identifier]
    extras = extra_models()
    if identifier in extras:
        return extras[identifier]
    return parametric(canonical_id(identifier))


def known(identifier):
    try:
        resolve(identifier)
        return True
    except (ValueError, TypeError, AttributeError):
        return False

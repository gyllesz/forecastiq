from dataclasses import dataclass

import numpy as np
import pandas as pd


@dataclass
class Dataset:
    products: dict[str, pd.DataFrame]
    frequency: str
    source_frequency: str
    notices: list[str]


def detect_frequency(index):
    dates = pd.DatetimeIndex(index).sort_values().unique()
    if len(dates) < 3:
        raise ValueError("Need at least three dates to detect weekly or monthly frequency")
    delta = np.median(np.diff(dates).astype("timedelta64[D]").astype(int))
    if 6 <= delta <= 8:
        return "weekly"
    if 27 <= delta <= 32:
        return "monthly"
    raise ValueError(f"Cannot detect weekly/monthly frequency: median gap is {delta:g} days")


def encode_events(raw, columns):
    result = pd.DataFrame(index=raw.index)
    for column in columns:
        if column not in raw:
            raise ValueError(f"Missing event column {column!r}")
        values = raw[column]
        numeric = pd.to_numeric(values, errors="coerce")
        if numeric.notna().all():
            if not numeric.isin([0, 1]).all():
                raise ValueError(f"Event {column!r} must be binary 0/1 or categorical text")
            result[f"event_{column}"] = numeric.astype(float)
        else:
            values = values.fillna("").astype(str)
            for category in sorted(set(values) - {"", "0", "none", "None"}):
                result[f"event_{column}={category}"] = values.eq(category).astype(float)
    return result


def monthly_aggregate(frame):
    rules = {c: ("last" if c == "soh" else "max" if c.startswith("event_") else "sum")
             for c in frame.columns}
    return frame.resample("MS").agg(rules)


def load_csv(path, *, date, sell_in, sell_out=None, soh=None, product=None,
             events=(), aggregate_monthly=False):
    raw = pd.read_csv(path, dtype={product: str} if product else None)
    mapping = {date: "date", sell_in: "sell_in"}
    for source, role in [(sell_out, "sell_out"), (soh, "soh"), (product, "product")]:
        if source:
            mapping[source] = role
    if len(mapping) != 2 + sum(bool(s) for s in (sell_out, soh, product)):
        raise ValueError("Each role must map to a different column")
    missing = set(mapping) - set(raw)
    if missing:
        raise ValueError(f"Missing mapped columns: {sorted(missing)}")
    canonical = raw[list(mapping)].rename(columns=mapping)
    canonical["date"] = pd.to_datetime(canonical.date, errors="raise")
    if canonical.date.isna().any():
        raise ValueError("Dates cannot be empty")
    canonical = pd.concat([canonical, encode_events(raw, events)], axis=1)
    if "product" not in canonical:
        canonical["product"] = "all"
    if canonical["product"].isna().any():
        raise ValueError("Product identifiers cannot be empty")
    products, frequencies, notices = {}, set(), []
    for product_name, group in canonical.groupby("product", sort=True):
        frame = group.drop(columns="product").set_index("date").sort_index()
        frequency = detect_frequency(frame.index)
        frequencies.add(frequency)
        if frequency == "monthly":
            frame.index = frame.index.to_period("M").to_timestamp()
        if frame.index.has_duplicates:
            raise ValueError(f"{product_name}: duplicate periods; aggregate to one row per product and period")
        for column in ["sell_in", "sell_out", "soh"]:
            if column in frame:
                frame[column] = pd.to_numeric(frame[column], errors="raise")
                if not np.isfinite(frame[column]).all() or (frame[column] < 0).any():
                    raise ValueError(f"{product_name}: {column} must contain finite nonnegative values")
        expected = (pd.date_range(frame.index[0], frame.index[-1], freq="MS") if frequency == "monthly"
                    else pd.date_range(frame.index[0], frame.index[-1], freq="7D"))
        if not frame.index.equals(expected):
            raise ValueError(f"{product_name}: missing/irregular periods; reconcile the CSV before running")
        if aggregate_monthly and frequency == "weekly":
            counts = pd.Series(1, index=frame.index).resample("MS").sum()
            notices.append(f"{product_name}: weekly totals assigned to the month of the CSV date; "
                           "SOH uses the last weekly snapshot. Boundary months may be partial.")
            frame = monthly_aggregate(frame)
            if counts.iloc[-1] < 4:
                notices.append(f"{product_name}: last aggregated month contains only {counts.iloc[-1]} weekly rows")
        products[str(product_name)] = frame
    if len(frequencies) != 1:
        raise ValueError("Products must share a single input frequency")
    source = frequencies.pop()
    return Dataset(products, "monthly" if aggregate_monthly else source, source, notices)


def stock_identity(frame, tolerance=1e-5):
    if "doh" in frame:
        return pd.Series(dtype=float, name="stock_residual")
    if not {"sell_out", "soh"} <= set(frame):
        return pd.Series(dtype=float, name="stock_residual")
    residual = frame.soh.diff() - frame.sell_in + frame.sell_out
    return residual.iloc[1:][residual.iloc[1:].abs() > tolerance].rename("stock_residual")


def seasonal_projection(values, horizon, season, trend=False):
    y = np.asarray(values, dtype=float)
    if len(y) < season:
        return np.repeat(y[-1], horizon)
    base = y[-season:]
    factor = 1.0
    if trend and len(y) >= 2 * season:
        earlier = y[-2 * season:-season]
        valid = earlier > 1e-8
        factor = float(np.median(base[valid] / earlier[valid])) if valid.any() else 1.0
        factor = np.clip(factor, 0.5, 2.0)
    return np.array([base[i % season] * factor ** (1 + i // season) for i in range(horizon)])


def load_calendar(path, *, date, events, frequency, aggregate_monthly=False):
    raw = pd.read_csv(path)
    if date not in raw:
        raise ValueError(f"Missing calendar date column {date!r}")
    frame = encode_events(raw, events)
    frame.index = pd.DatetimeIndex(pd.to_datetime(raw[date], errors="raise"))
    if frame.index.has_duplicates:
        raise ValueError("Calendar has duplicate dates")
    frame = frame.sort_index()
    if frequency == "monthly" or aggregate_monthly:
        frame = frame.resample("MS").max()
    return frame.fillna(0)


def make_future(train, dates, frequency, calendar=None):
    """Never accepts held-out observations; only dates and a known event calendar."""
    dates = pd.DatetimeIndex(dates)
    future = pd.DataFrame(index=dates)
    season = 12 if frequency == "monthly" else 52
    if "sell_out" in train:
        future["sell_out"] = seasonal_projection(train.sell_out, len(dates), season, trend=True)
    if "soh" in train:
        known = train.soh.dropna()
        future["soh"] = float(known.iloc[-1]) if len(known) else np.nan
    if "doh" in train:
        known = train.doh.dropna()
        future["doh"] = float(known.iloc[-1]) if len(known) else np.nan
    event_columns = [c for c in train if c.startswith("event_")]
    if calendar is not None:
        event_columns = sorted(set(event_columns) | set(calendar.columns))
    for column in event_columns:
        future[column] = (calendar[column].reindex(dates).fillna(0).values
                          if calendar is not None and column in calendar else 0.0)
    future.attrs["calendar"] = calendar
    return future


def monthly_phasing(dates, values, product, model):
    series = pd.Series(np.maximum(np.asarray(values, dtype=float), 0), index=pd.DatetimeIndex(dates))
    monthly = series.resample("MS").sum()
    # A weekly run can touch a thirteenth, partial boundary month. The caller
    # uses a full 12-month output window and handles this before calling here.
    total = monthly.sum()
    if not np.isfinite(total) or total <= 0:
        raise ValueError("Cannot calculate phasing for a zero or nonfinite annual forecast")
    percent = monthly / total * 100
    percent.iloc[-1] += 100 - percent.sum()
    return pd.DataFrame({"product": product, "model": model, "month": monthly.index,
                         "forecast_sell_in": monthly.values, "percent": percent.values,
                         "annual_total": total})

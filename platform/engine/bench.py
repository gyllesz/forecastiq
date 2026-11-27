"""CSV column mapping and a reproducible forecasting comparison."""
import argparse
import hashlib
import json
from pathlib import Path
import re
import time

import forecastbench as fb
import numpy as np
import pandas as pd


def parser():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("csv", type=Path, nargs="?")
    p.add_argument("--date")
    p.add_argument("--sell-in")
    p.add_argument("--sell-out")
    p.add_argument("--soh")
    p.add_argument("--product")
    p.add_argument("--event", action="append", default=[], help="Repeat for binary or categorical event columns")
    p.add_argument("--calendar", type=Path, help="Known events only, historical and future; never actual sales/stock")
    p.add_argument("--calendar-date", help="Calendar date column, defaults to --date")
    p.add_argument("--aggregate-monthly", action="store_true")
    p.add_argument("--horizon", type=int, help="Backtest periods, default 3 months or 12 weeks")
    p.add_argument("--min-train", type=int, help="Initial training periods; defaults to two seasons if possible")
    p.add_argument("--step", type=int, help="Origin spacing, defaults to horizon")
    p.add_argument("--rank-by", choices=["wape", "mae", "rmse", "mape", "mase", "bias"], default="wape")
    p.add_argument("--models", default=",".join(fb.models()), help="Comma-separated candidate names")
    p.add_argument("--top", type=int, default=3, help="Number of ranked models to chart, plus FLOW")
    p.add_argument("--output", type=Path, default=Path("results"))
    p.add_argument("--fast", action="store_true", help="Run only quick local candidates")
    p.add_argument("--offline-check", action="store_true", help="Probe all adapters with Internet sockets disabled")
    p.add_argument("--data-dir", type=Path, help="Read the three source workbooks directly")
    p.add_argument("--frequency", choices=["weekly", "monthly"], default="weekly", help="Workbook aggregation")
    p.add_argument("--brands", help="Optional comma-separated brand filter")
    p.add_argument("--inventory-only", action="store_true", help="Restrict monthly workbook history to complete auxiliaries")
    p.add_argument("--excel", action="store_true", help="Write forecast.xlsx with four finance-ready sheets")
    p.add_argument("--annual-total", type=float, default=100000000, help="Annual finance plan for Excel phasing")
    p.add_argument("--australian-calendar", action="store_true", help="Optional Australian event assumptions, CSV mode")
    return p


def forecast_window(frame, frequency):
    start_month = frame.index[-1].to_period("M").to_timestamp() + pd.offsets.MonthBegin(1)
    end_month = start_month + pd.DateOffset(months=12)
    if frequency == "monthly":
        dates = pd.date_range(start_month, periods=12, freq="MS")
    else:
        dates = pd.date_range(frame.index[-1] + pd.Timedelta(days=7),
                              end_month - pd.Timedelta(days=1), freq="7D")
    return dates, start_month, end_month


def file_label(product):
    slug = re.sub(r"[^a-zA-Z0-9_-]", "_", product)
    return slug + "_" + hashlib.sha256(product.encode()).hexdigest()[:6]


def plot_outputs(output, product, frame, predictions, selected, phased):
    import matplotlib.pyplot as plt
    slug = file_label(product)
    for model in selected:
        pred = predictions.loc[predictions.model == model]
        if pred.empty:
            continue
        fig, ax = plt.subplots(figsize=(11, 4.5), layout="constrained")
        ax.plot(frame.index, frame.sell_in, color="#263238", linewidth=1.8, label="Actual sell-in")
        for i, (_, fold) in enumerate(pred.groupby("origin")):
            ax.plot(fold.date, fold.predicted, marker="o", markersize=3, color="#00796b",
                    alpha=.7, label="Backtest forecast" if i == 0 else None)
        ax.set(title=f"{product}: {model} rolling forecasts", ylabel="Sell-in (CSV units)")
        ax.legend()
        ax.grid(alpha=.2)
        fig.savefig(output / f"{slug}_backtest_{model}.png", dpi=150)
        plt.close(fig)
    fig, ax = plt.subplots(figsize=(11, 4.5), layout="constrained")
    monthly_actual = frame.sell_in.resample("MS").sum()
    ax.plot(monthly_actual.index[-12:], monthly_actual.values[-12:], color="#263238", label="Actual sell-in")
    for model in selected:
        rows = phased.loc[phased.model == model]
        if len(rows):
            ax.plot(rows.month, rows.forecast_sell_in, marker="o", markersize=4, label=model)
    ax.set(title=f"{product}: next 12 complete months", ylabel="Monthly sell-in (CSV units)")
    ax.legend()
    ax.grid(alpha=.2)
    fig.savefig(output / f"{slug}_forecast_12_months.png", dpi=150)
    plt.close(fig)


def explain_flow(product, result, start, end, frequency):
    lines = [f"## {product}", ""]
    if result.skipped:
        return lines + [f"FLOW skipped: {result.reason}", ""]
    drivers = result.drivers.loc[(result.drivers.index >= start) & (result.drivers.index < end)]
    for month, group in drivers.groupby(drivers.index.to_period("M")):
        first = group.iloc[0]
        demand = group.sell_out.sum()
        adjustment = group.stock_adjustment.sum()
        deficit = first.target_cover_weeks - first.opening_cover_weeks
        direction = "below" if deficit >= 0 else "above"
        action = "rebuilding" if adjustment >= 0 else "reducing"
        weeks_basis = "at the first forecast week" if frequency == "weekly" else "at month opening"
        lines.append(
            f"- {month.strftime('%B %Y')}: sell-in {demand + adjustment:,.0f} units consists of "
            f"{demand:,.0f} expected sell-out plus {adjustment:+,.0f} stock adjustment. "
            f"Opening stock is {abs(deficit):.2f} weeks {direction} the event-adjusted target "
            f"of {first.target_cover_weeks:.2f} weeks {weeks_basis} "
            f"(usual target {first.usual_cover_weeks:.2f} weeks). "
            f"The forecast is {action} stock over this month."
        )
    return lines + [""]


def run(args, *, dataset=None, calendar=None, render_charts=True, sources=None):
    if args.offline_check:
        from forecastbench.offline import check_offline
        return check_offline()
    started = time.perf_counter()
    if args.top < 1:
        raise ValueError("--top must be positive")
    if not np.isfinite(args.annual_total) or args.annual_total < 0:
        raise ValueError("--annual-total must be finite and nonnegative")
    from forecastbench.models import select_models
    from forecastbench.models import split_ids
    requested = list(dict.fromkeys(args.models if isinstance(args.models, list) else split_ids(args.models)))
    unknown = {name for name in requested if not fb.known(name)}
    if unknown:
        raise ValueError(f"Unknown models: {sorted(unknown)}")
    names = select_models(requested, fast=args.fast)
    if not names:
        raise ValueError("No quick candidates remain after --fast; select a quick model")
    if args.excel:
        names = list(dict.fromkeys(names + ["seasonal_naive", "rolling_mean", "flat_split"]))
    if dataset is not None:
        data = dataset
    elif args.data_dir:
        from loaders.workbooks import load_workbooks, australian_calendar
        real = load_workbooks(args.data_dir)
        data = real.dataset(args.frequency, args.brands.split(",") if args.brands else None,
                            inventory_only=args.inventory_only)
        if not data.products:
            raise ValueError("No eligible brands")
        first = min(f.index.min() for f in data.products.values())
        last = max(f.index.max() for f in data.products.values())
        calendar = australian_calendar(first - pd.Timedelta(days=60),
                                       last + pd.Timedelta(days=430), data.frequency)
        for frame in data.products.values():
            for c in calendar:
                frame[c] = calendar[c].reindex(frame.index).to_numpy()
        sources = real.sources
    else:
        if not args.csv or not args.date or not args.sell_in:
            raise ValueError("CSV mode requires csv, --date and --sell-in; or use --data-dir/--offline-check")
        data = fb.load_csv(args.csv, date=args.date, sell_in=args.sell_in, sell_out=args.sell_out,
                           soh=args.soh, product=args.product, events=args.event,
                           aggregate_monthly=args.aggregate_monthly)
        calendar = (fb.load_calendar(args.calendar, date=args.calendar_date or args.date,
                                events=args.event, frequency=data.frequency,
                                aggregate_monthly=args.aggregate_monthly) if args.calendar else None)
        if args.australian_calendar and calendar is None:
            from forecastbench.calendar import assumption_calendar, CALENDAR_ASSUMPTIONS
            first = min(f.index.min() for f in data.products.values())
            last = max(f.index.max() for f in data.products.values())
            dates = pd.date_range(first, last + pd.Timedelta(days=450),
                                  freq="MS" if data.frequency == "monthly" else "7D")
            calendar = assumption_calendar(dates, data.frequency)
            for frame in data.products.values():
                for c in calendar:
                    frame[c] = calendar[c].reindex(frame.index).fillna(0).values
            data.notices.extend(CALENDAR_ASSUMPTIONS)
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    # Do not mingle charts from an earlier run. Require a fresh results subfolder.
    if (output / "run.json").exists():
        raise ValueError(f"{output} contains a previous run; choose a new --output directory")
    notices = list(data.notices)
    if args.event and calendar is None:
        notices.append("No calendar supplied: future event dummies are zero at every origin.")
    if calendar is not None:
        notices.append("Calendar assumed known at every backtest origin. Use only events that were scheduled then.")
    ranks, predictions, skipped, phasings, all_forecasts, driver_tables, configs = [], [], [], [], [], [], []
    runtime_rows, explanation_rows, path_b_rows = [], [], []
    ranked_products = 0
    driver_text = ["# Sell-in drivers", "",
                   "These are FLOW model estimates, not proven causal effects. Units follow the CSV. "
                   "SOH must be end-of-period stock in the same units as sell-in and sell-out. "
                   "Monthly cover uses 52/12 weeks per month. Future sell-out and stock are projections.", ""]
    for product, frame in data.products.items():
        horizon = args.horizon if args.horizon is not None else (3 if data.frequency == "monthly" else 12)
        season = 12 if data.frequency == "monthly" else 52
        initial = args.min_train if args.min_train is not None else (
            2 * season if len(frame) >= 2 * season + horizon else season + season // 2)
        configs.append({"product": product, "points": len(frame), "initial_train": initial, "horizon": horizon,
                        "step": args.step or horizon})
        print(f"\n{product}: {len(frame)} {data.frequency} points, horizon {horizon}, initial train {initial}", flush=True)
        residual = fb.stock_identity(frame)
        if len(residual):
            notices.append(f"{product}: {len(residual)} stock identity residuals, max {residual.abs().max():.6g}")
        try:
            tested = fb.backtest(frame, data.frequency, names, horizon=horizon, min_train=initial,
                                 step=args.step, calendar=calendar, rank_by=args.rank_by)
        except ValueError as exc:
            skipped.append(pd.DataFrame([{"product": product, "model": "all", "stage": "backtest",
                                          "origin": "", "reason": str(exc)}]))
            driver_text.extend([f"## {product}", "", f"No backtest available: {exc}", ""])
            print(f"SKIP {product}: {exc}", flush=True)
            continue
        notices.extend(f"{product}: {n}" for n in tested.notes)
        tested.ranking.insert(0, "product", product)
        tested.predictions.insert(0, "product", product)
        tested.skips.insert(0, "product", product)
        ranks.append(tested.ranking)
        predictions.append(tested.predictions)
        skipped.append(tested.skips)
        if len(tested.ranking):
            print(tested.ranking.to_string(index=False, float_format=lambda v: f"{v:.3f}"), flush=True)
        dates, start_month, end_month = forecast_window(frame, data.frequency)
        future = fb.make_future(frame, dates, data.frequency, calendar)
        if calendar is not None and not dates.isin(calendar.index).all():
            notices.append(f"{product}: calendar omits some forecast dates; omitted dates assumed to have no event")
        candidates = tested.ranking.model.head(args.top).to_list()
        if "flow" not in candidates:
            candidates.append("flow")
        forecasts, phased_frames = {}, []
        # Try every ranked model so a failed final fit does not prevent best-model output.
        for name in list(dict.fromkeys(tested.ranking.model.to_list() + ["flow"])):
            fit_started = time.perf_counter()
            result = fb.safe_forecast(fb.resolve(name), frame, future, data.frequency)
            runtime_rows.append({"product": product, "model": name, "stage": "forecast",
                                 "runtime_seconds": time.perf_counter() - fit_started,
                                 "reason": result.reason})
            forecasts[name] = result
            if result.skipped:
                skipped.append(pd.DataFrame([{"product": product, "model": name, "stage": "forecast",
                                              "origin": frame.index[-1], "reason": result.reason}]))
                continue
            mask = (dates >= start_month) & (dates < end_month)
            try:
                phasing = fb.monthly_phasing(dates[mask], result.values[mask], product, name)
            except ValueError as exc:
                result.reason = str(exc)
                skipped.append(pd.DataFrame([{"product": product, "model": name, "stage": "phasing",
                                              "origin": frame.index[-1], "reason": str(exc)}]))
                continue
            if len(phasing) != 12:
                raise ValueError("Forecast window did not produce 12 calendar months")
            phased_frames.append(phasing)
            forecast_table = pd.DataFrame({"product": product, "model": name, "date": dates,
                                          "forecast_sell_in": result.values})
            if len(result.lower) == len(dates):
                forecast_table["lower_80"] = np.maximum(np.minimum(result.lower, result.values), 0)
                forecast_table["upper_80"] = np.maximum(result.upper, result.values)
                forecast_table["interval_method"] = "model_native"
            else:
                residuals = tested.predictions.loc[tested.predictions.model.eq(name)]
                width = (np.quantile(np.abs(residuals.actual - residuals.predicted), .8)
                         if len(residuals) else np.nan)
                forecast_table["lower_80"] = np.maximum(result.values - width, 0)
                forecast_table["upper_80"] = result.values + width
                forecast_table["interval_method"] = "pooled_backtest_absolute_error_80pct"
            forecast_table["unadjusted"] = (result.drivers.sell_out.values if name == "flow" else
                result.drivers.unadjusted.values if "unadjusted" in result.drivers else result.values)
            all_forecasts.append(forecast_table)
            if name == "calendar_ridge":
                explanation_rows.append(result.drivers.rename_axis("date").reset_index().assign(product=product))
            if name == "flow":
                drivers = result.drivers.reset_index()
                drivers.insert(0, "product", product)
                driver_tables.append(drivers)
        available = [name for name in tested.ranking.model if name in forecasts and not forecasts[name].skipped]
        best = available[0] if available else None
        if best:
            ranked_products += 1
            print(f"Selected {best} for {product}; output months {start_month:%Y-%m} to "
                  f"{(end_month - pd.DateOffset(months=1)):%Y-%m}", flush=True)
            # Refit the selected model at the requested horizon, preserving interval semantics.
            short_dates = dates[:horizon]
            started_short = time.perf_counter()
            short = fb.safe_forecast(fb.resolve(best), frame,
                                     fb.make_future(frame, short_dates, data.frequency, calendar), data.frequency)
            runtime_rows.append({"product": product, "model": best, "stage": "requested_horizon",
                                 "runtime_seconds": time.perf_counter() - started_short,
                                 "reason": short.reason})
            if short.skipped:
                skipped.append(pd.DataFrame([{"product": product, "model": best, "stage": "requested_horizon",
                                              "origin": frame.index[-1], "reason": short.reason}]))
            else:
                baseline = fb.safe_forecast(fb.resolve("rolling_mean"), frame,
                                             fb.make_future(frame, short_dates, data.frequency, calendar),
                                             data.frequency)
                width = None
                if len(short.lower) != horizon:
                    residuals = tested.predictions.loc[tested.predictions.model.eq(best)]
                    width = np.quantile(np.abs(residuals.actual - residuals.predicted), .8)
                lower = short.lower if width is None else short.values - width
                upper = short.upper if width is None else short.values + width
                path_b_rows.append(pd.DataFrame({"product": product, "model": best, "date": short_dates,
                    "forecast_sell_in": short.values, "lower_80": np.maximum(lower, 0),
                    "upper_80": np.maximum(upper, short.values),
                    "naive_rolling_mean": baseline.values,
                    "interval_method": "model_native" if width is None else "pooled_backtest_absolute_error_80pct"}))
        else:
            notices.append(f"{product}: no ranked model could produce annual phasing")
        phased = pd.concat(phased_frames, ignore_index=True) if phased_frames else pd.DataFrame(
            columns=["product", "model", "month", "forecast_sell_in", "percent", "annual_total"])
        phasings.append(phased.loc[phased.model.isin({best, "flow"})].assign(
            role=lambda df: np.where(df.model == best, "best", "flow_comparison")))
        driver_text.extend(explain_flow(product, forecasts["flow"], start_month, end_month, data.frequency))
        selected = list(dict.fromkeys(([best] if best else []) + candidates))
        if render_charts:
            plot_outputs(output, product, frame, tested.predictions, selected, phased)
    def save(frames, filename, columns):
        pd.concat(frames, ignore_index=True).to_csv(output / filename, index=False) if frames else pd.DataFrame(
            columns=columns).to_csv(output / filename, index=False)
    save(ranks, "ranking.csv", ["product", "rank", "model", "wape"])
    save(predictions, "backtest.csv", ["product", "model", "origin", "date", "actual", "predicted"])
    save(skipped, "skips.csv", ["product", "model", "stage", "origin", "reason"])
    save(phasings, "phasing.csv", ["product", "model", "month", "forecast_sell_in", "percent", "role"])
    save(all_forecasts, "forecasts.csv", ["product", "model", "date", "forecast_sell_in"])
    save(driver_tables, "flow_drivers.csv", ["product", "date"])
    save(explanation_rows, "factor_explanations.csv", ["product", "date", "unadjusted"])
    save(path_b_rows, "forecast_horizon.csv", ["product", "model", "date", "forecast_sell_in", "lower_80", "upper_80"])
    timings = [pd.DataFrame(runtime_rows)]
    for rank in ranks:
        timings.append(rank[["product", "model", "runtime_seconds"]].assign(stage="backtest", reason=""))
    for skip in skipped:
        if "runtime_seconds" in skip:
            timings.append(skip[["product", "model", "runtime_seconds", "stage", "reason"]])
    save(timings, "runtimes.csv", ["product", "model", "stage", "runtime_seconds", "reason"])
    (output / "drivers.md").write_text("\n".join(driver_text), encoding="utf-8")
    elapsed = time.perf_counter() - started
    provenance = {
        "runtime_seconds": elapsed, "input_sha256": hashlib.sha256(args.csv.read_bytes()).hexdigest() if args.csv else None,
        "lilly_sources": sources,
        "calendar_sha256": hashlib.sha256(args.calendar.read_bytes()).hexdigest() if args.calendar else None,
        "frequency": data.frequency, "source_frequency": data.source_frequency,
        "models": names, "rank_by": args.rank_by, "products": configs,
        "notices": sorted(set(notices)), "arguments": {k: str(v) if isinstance(v, Path) else v for k, v in vars(args).items()},
        "python": __import__("sys").version,
    }
    (output / "run.json").write_text(json.dumps(provenance, indent=2), encoding="utf-8")
    if args.excel:
        from forecastbench.outputs import RunOutputs
        RunOutputs(output, dataset=data, calendar=calendar).excel(args.annual_total).save(output / "forecast.xlsx")
    skips = pd.read_csv(output / "skips.csv")
    if len(skips):
        print("\nSkipped candidates:\n" + skips.to_string(index=False), flush=True)
    print(f"\nSaved {output}. Runtime: {elapsed:.2f}s", flush=True)
    if ranked_products == 0:
        print("No ranked forecast available. See skips.csv and run.json.", flush=True)
        return 2
    return 0


def main():
    args = parser().parse_args()
    try:
        return run(args)
    except (ValueError, OSError, KeyError) as exc:
        print(f"Input/configuration error: {exc}")
        return 2


if __name__ == "__main__":
    raise SystemExit(main())

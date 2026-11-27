"""Shared computed JSON and Excel views over a completed benchmark."""
import json
from pathlib import Path

import numpy as np
import pandas as pd

from .calendar import event_label
from .names import humanize, plain_name
from . import selection
from . import ROOT

METHOD_SELECTION = ROOT / "method_selection.json"
FACTORS = {"holidays": ("public_holidays", "Public holidays"), "eofy": ("eofy", "End of financial year"),
           "december": ("year_end", "December and Christmas"), "pbs": ("pbs_price_changes", "PBS price changes")}


def recommended_method(product, frequency="monthly"):
    """The methods the method test chose for a brand, or pending until that test has been run."""
    chosen = selection.methods_for(selection.load(METHOD_SELECTION), product, frequency)
    if all(method is None for method in chosen.values()):
        return {"status": "pending", "split_method": None, "order_method": None}
    return {"status": "tested", "split_method": chosen["split_method"], "order_method": chosen["order_method"]}


class OutputUnavailable(ValueError):
    pass


NO_FORECAST = "Not enough recent orders to forecast this brand."
NO_STOCK = "No wholesaler stock data for this brand."


class NoForecast(OutputUnavailable):
    def __init__(self):
        super().__init__(NO_FORECAST)


class NoStockData(OutputUnavailable):
    def __init__(self):
        super().__init__(NO_STOCK)


def records(frame):
    return json.loads(frame.to_json(orient="records", date_format="iso"))


def selected_model_fields(selected: str | None, frequency: str = "monthly") -> dict:
    if selected is None:
        return {"selected_model": None, "matches_selected": False,
                "model_note": "No forecast was selected for this brand. Stock-aware explanation only."}
    return {"selected_model": selected, "matches_selected": selected == "flow",
            "model_note": "" if selected == "flow" else
            f"Stock-aware explanation. This brand's selected forecast is the {plain_name(selected, frequency)}."}


def family_of(term):
    event = term.split("@", 1)[0].split("=", 1)[0]
    if event.startswith("event_holiday_"):
        return "public_holidays"
    if event == "event_eofy":
        return "eofy"
    if event in {"event_christmas", "event_boxing_day", "event_december"}:
        return "year_end"
    if event.startswith("event_pbs_"):
        return "pbs_price_changes"
    return event.removeprefix("event_")


def split_total(weights, total, decimals=2):
    """Largest remainder allocation; last float absorbs JSON arithmetic residue."""
    weights = np.asarray(weights, dtype=float)
    if not np.isfinite(weights).all() or weights.sum() <= 0:
        raise OutputUnavailable("Cannot allocate a zero or nonfinite forecast")
    units = int(round(total * 10 ** decimals))
    exact = weights / weights.sum() * units
    allocated = np.floor(exact).astype(np.int64)
    remaining = units - int(allocated.sum())
    allocated[np.argsort(exact - allocated, kind="stable")[::-1][:remaining]] += 1
    result = (allocated / 10 ** decimals).tolist()
    result[-1] = total - sum(result[:-1])
    return result


class RunOutputs:
    def __init__(self, directory, *, dataset, calendar=None, run_id=None, assumptions=(), overrides=()):
        self.directory = Path(directory)
        self.overrides = list(overrides)
        self.data, self.calendar = dataset, calendar
        self.run_id = run_id or self.directory.name
        self.assumptions = list(assumptions)
        self.meta = json.loads((self.directory / "run.json").read_text())
        self.tables = {}
        for name in ["ranking", "backtest", "skips", "forecasts", "phasing", "flow_drivers", "runtimes",
                     "factor_explanations"]:
            try:
                self.tables[name] = pd.read_csv(self.directory / f"{name}.csv", dtype={"product": str})
            except pd.errors.EmptyDataError:
                self.tables[name] = pd.DataFrame()
        for name, column in [("backtest", "date"), ("forecasts", "date"), ("phasing", "month"),
                              ("flow_drivers", "date"), ("factor_explanations", "date")]:
            if column in self.tables[name]:
                self.tables[name][column] = pd.to_datetime(self.tables[name][column])

    def context(self):
        return {"run_id": self.run_id, "frequency": self.data.frequency, "assumptions": self.assumptions,
                "notices": [humanize(n, self.data.frequency) for n in self.meta["notices"]]}

    def results(self):
        forecast = self.tables["forecasts"].rename(columns={"forecast_sell_in": "predicted",
                                                           "lower_80": "lower", "upper_80": "upper"}).copy()
        forecast["actual"] = None
        for column in ["lower", "upper"]:
            if column not in forecast:
                forecast[column] = None
        return {**self.context(), "ranking": records(self.tables["ranking"]),
                "backtest": records(self.tables["backtest"]), "forecast": records(forecast),
                "skips": records(self.tables["skips"]), "runtimes": records(self.tables["runtimes"]),
                "runtime_seconds": self.meta["runtime_seconds"],
                "settings": self.meta["arguments"]}

    def products(self, product=None):
        if product is not None and product not in self.data.products:
            raise ValueError(f"Unknown product {product!r}")
        return [product] if product is not None else list(self.data.products)

    def usable_products(self, product=None, *, model="best", flow=False, flat=False):
        usable, skips = [], []
        for p in self.products(product):
            try:
                if flow:
                    self.driver_rows(p)
                else:
                    _, monthly = self.monthly(p, model)
                    self.historical_shares(p, monthly.index)
                if flat:
                    rank = self.tables["ranking"]
                    rows = rank.loc[rank["product"].eq(p) & rank.model.eq("flat_split")]
                    if rows.empty or not np.isfinite(rows.wape.iloc[0]):
                        raise NoForecast()
                usable.append(p)
            except OutputUnavailable as exc:
                if product is not None:
                    raise
                skips.append({"product": p, "reason": str(exc)})
        if not usable:
            reasons = list(dict.fromkeys(row["reason"] for row in skips))
            if reasons == [NO_FORECAST]:
                raise NoForecast()
            if reasons == [NO_STOCK]:
                raise NoStockData()
            raise OutputUnavailable(" ".join(reasons) or NO_FORECAST)
        return usable, skips

    def servable(self, product, identifier):
        """True when this run computed, ranked and forecast the method for the brand."""
        rank, forecasts = self.tables["ranking"], self.tables["forecasts"]
        if rank.empty or forecasts.empty:
            return False
        ranked = rank.loc[rank["product"].eq(product) & rank.model.eq(identifier)]
        return (not ranked.empty and bool(np.isfinite(ranked.wape.iloc[0]))
                and bool((forecasts["product"].eq(product) & forecasts.model.eq(identifier)).any()))

    def applied_methods(self, product, model="best"):
        """The method_selection.json methods this run can serve for the brand (None where it cannot)."""
        if model != "best":
            return {"order_method": None, "split_method": None}
        chosen = selection.methods_for(selection.load(METHOD_SELECTION), product, self.data.frequency)
        return {kind: chosen[kind]["id"] if chosen[kind] and self.servable(product, chosen[kind]["id"]) else None
                for kind in selection.KINDS}

    def selected(self, product, model="best"):
        if model != "best":
            return model
        rows = self.tables["phasing"]
        picked = rows.loc[rows["product"].eq(product) & rows.role.eq("best")]
        if picked.empty:
            raise NoForecast()
        # A method named in method_selection.json replaces the ranking pick.
        return self.applied_methods(product)["order_method"] or picked.model.iloc[0]

    def selected_models(self, product=None):
        result = {}
        for p in self.products(product):
            try:
                result[p] = self.selected(p)
            except OutputUnavailable:
                result[p] = None
        return result

    def monthly(self, product, model="best", forecast=None):
        name = self.selected(product, model)
        if forecast is None:
            frame = self.tables["forecasts"]
            rows = frame.loc[frame["product"].eq(product) & frame.model.eq(name)]
            if rows.empty:
                raise NoForecast()
            forecast = pd.Series(rows.forecast_sell_in.values, index=rows.date)
        frame = self.data.products[product]
        start = frame.index[-1].to_period("M").to_timestamp() + pd.offsets.MonthBegin(1)
        dates = pd.date_range(start, periods=12, freq="MS")
        monthly = forecast.resample("MS").sum().reindex(dates)
        if monthly.isna().any():
            raise NoForecast()
        return name, monthly

    def historical_shares(self, product, dates):
        frame = self.data.products[product]
        monthly = frame.sell_in.resample("MS").sum()
        if self.data.frequency == "weekly":
            start = frame.index[0].to_period("M").to_timestamp()
            end = frame.index[-1].to_period("M").to_timestamp()
            monthly = monthly.loc[(monthly.index > start) & (monthly.index < end)]
        means = monthly.groupby(monthly.index.month).mean()
        if not set(dates.month) <= set(means.index):
            raise NoForecast()
        weights = means.reindex(dates.month).values
        return split_total(weights, 100)

    def phasing(self, annual_total=100000000, model="best", product=None):
        products = []
        usable, skips = self.usable_products(product, model=model)
        for p in usable:
            name, monthly = self.monthly(p, model)
            engine_units = monthly.values.astype(float)
            applied = self.applied_methods(p, model)
            if applied["split_method"]:
                # The order method sets the level; the split method sets how the year divides across months.
                _, shape = self.monthly(p, applied["split_method"])
                if shape.sum() > 0 and engine_units.sum() > 0:
                    engine_units = engine_units.sum() * shape.to_numpy(dtype=float) / shape.sum()
            engine_percent = split_total(engine_units, 100)
            overrides = self.applied_overrides(p, monthly.index) if model == "best" else {}
            units = self.overridden_units(p, engine_units, overrides)
            percentages = split_total(units, 100)
            amounts = split_total(units, annual_total)
            flat = split_total(np.ones(12), 100)
            flat_amounts = split_total(np.ones(12), annual_total)
            history = self.historical_shares(p, monthly.index)
            history_amounts = split_total(history, annual_total)
            products.append({"product": p, "model": name, "model_name": plain_name(name, self.data.frequency),
                "applied_methods": applied, "annual_total": annual_total,
                "recommended_method": recommended_method(p, self.data.frequency),
                "months": [{"date": date.strftime("%Y-%m-%d"), "forecast": float(units[i]),
                    "percent": percentages[i], "amount": amounts[i], "flat_percent": flat[i],
                    "flat_amount": flat_amounts[i], "historical_percent": history[i],
                    "historical_amount": history_amounts[i], "overridden": i in overrides,
                    "engine_share": engine_percent[i], "engine_units": float(engine_units[i]),
                    "override": overrides.get(i)}
                    for i, date in enumerate(monthly.index)]})
        return {**self.context(), "products": products, "skips": skips,
                "baseline_method": "Mean observed sell-in for each calendar month, normalized to 100%. "
                "Weekly boundary months excluded. An equal split gives 1/12 to each month, rounded to 8.33/8.34."}

    def applied_overrides(self, product, dates):
        """Index of each forecast month to its override, matched by product and YYYY-MM."""
        months = [d.strftime("%Y-%m") for d in dates]
        return {months.index(o["month"]): o for o in self.overrides
                if o["product"] == product and o["month"] in months}

    def overridden_units(self, product, engine_units, applied):
        """Units overrides replace a month; share overrides fix its share and rescale the rest."""
        units = engine_units.copy()
        for i, o in applied.items():
            if o.get("units") is not None:
                units[i] = float(o["units"])
        shares = {i: float(o["share"]) for i, o in applied.items() if o.get("share") is not None}
        if not shares:
            return units
        fixed = sum(shares.values())
        rest = [i for i in range(len(units)) if i not in shares]
        rest_total = units[rest].sum()
        if fixed > 100 or (fixed < 100 and rest_total <= 0):
            raise OutputUnavailable(f"{product}: share overrides cannot make a split that totals 100%")
        total = units.sum()
        result = units.copy()
        for i, share in shares.items():
            result[i] = total * share / 100
        if rest:
            result[rest] = units[rest] / rest_total * total * (100 - fixed) / 100 if rest_total > 0 else 0
        return result

    def events_near(self, date, calendar=None):
        calendar = self.calendar if calendar is None else calendar
        if calendar is None:
            return []
        start = date.to_period("M").to_timestamp() - pd.DateOffset(months=1)
        end = date.to_period("M").to_timestamp() + pd.DateOffset(months=2)
        window = calendar.loc[(calendar.index >= start) & (calendar.index < end)]
        events = []
        for column in window:
            for event_date in window.index[window[column].gt(0)]:
                events.append({"event": column.removeprefix("event_"),
                    "label": event_label(column),
                    "date": event_date.strftime("%Y-%m-%d"),
                    "relation": "in_month" if event_date.month == date.month else "near_month",
                    "assumption": bool(self.assumptions)})
        return events

    def driver_rows(self, product, rows=None, calendar=None, month=None):
        if rows is None:
            table = self.tables["flow_drivers"]
            rows = table.loc[table["product"].eq(product)].set_index("date") if len(table) else pd.DataFrame()
        if rows.empty:
            raise NoStockData()
        start = self.data.products[product].index[-1].to_period("M").to_timestamp() + pd.offsets.MonthBegin(1)
        rows = rows.loc[(rows.index >= start) & (rows.index < start + pd.DateOffset(months=12))]
        result = []
        for period, group in rows.groupby(rows.index.to_period("M")):
            date = period.to_timestamp()
            if month is not None and date.month != month:
                continue
            first, last = group.iloc[0], group.iloc[-1]
            demand = float(group.sell_out.sum())
            adjustment = float(group.stock_adjustment.sum())
            gap = float(first.target_stock - first.opening_stock)
            target = float(first.target_cover_weeks)
            events = self.events_near(date, calendar)
            line = (f"{date:%B %Y}: forecast sell-in {demand + adjustment:,.0f} units equals "
                    f"{demand:,.0f} projected sell-out plus {adjustment:+,.0f} stock adjustment. "
                    f"Opening stock {first.opening_stock:,.0f}; target {target:.2f} weeks of cover "
                    f"at {'the first forecast week' if self.data.frequency == 'weekly' else 'month opening'} "
                    f"({first.target_stock:,.0f} units), a {gap:+,.0f} unit gap. "
                    f"Projected closing stock {last.projected_stock:,.0f}.")
            if events:
                line += " Events in or near this month: " + ", ".join(sorted({e["label"] for e in events})) + "."
            result.append({"product": product, "date": date.strftime("%Y-%m-%d"),
                "forecast_sell_in": demand + adjustment, "forecast_sell_out": demand,
                "opening_stock": float(first.opening_stock), "target_stock": float(first.target_stock),
                "projected_stock": float(last.projected_stock), "target_cover_weeks": target,
                "gap": gap, "stock_adjustment": adjustment, "events": events, "explanation": line,
                "periods": records(group.drop(columns="product", errors="ignore").rename_axis("date").reset_index())})
        return result

    def drivers(self, month=None, product=None):
        usable, skips = self.usable_products(product, flow=True)
        selected = self.selected_models(product)
        return {**self.context(), "model": "flow", "skips": skips, "interpretation": "Model estimates, not proven causal effects. "
                "Gap is target minus opening stock at the first period of the month.",
                "selected_models": selected,
                "drivers": [{**row, **selected_model_fields(selected[p], self.data.frequency)}
                            for p in usable for row in self.driver_rows(p, month=month)]}

    def adjustments(self, month=None, product=None, off=()):
        unknown = set(off) - set(FACTORS)
        if unknown:
            raise ValueError(f"Unknown factors {sorted(unknown)}; use {', '.join(FACTORS)}")
        products = [product] if product is not None else list(self.data.products)
        factors = self.tables["factor_explanations"]
        forecasts = self.tables["forecasts"]
        if factors.empty or forecasts.empty:
            raise NoForecast()
        saved = forecasts.loc[forecasts.model.eq("calendar_ridge"),
                              ["product", "date", "forecast_sell_in"]]
        rows = factors.merge(saved, on=["product", "date"], how="inner", validate="1:1")
        rows = rows.loc[rows["product"].isin(products)]
        if rows.empty:
            raise NoForecast()
        if month is not None:
            rows = rows.loc[rows.date.dt.month.eq(month)]
        terms = [c for c in factors if c.startswith("event_")]
        result = []
        for row in rows.to_dict("records"):
            families = dict.fromkeys(["public_holidays", "eofy", "year_end", "pbs_price_changes"], 0.0)
            for term in terms:
                family = family_of(term)
                value = row[term]
                families[family] = families.get(family, 0.0) + (float(value) if pd.notna(value) else 0.0)
            unadjusted = float(row["unadjusted"])
            factors = {key: families.get(family, 0.0) for key, (family, _) in FACTORS.items()}
            # Supplied events outside the four standard factors cannot be switched off.
            net = sum(families.values()) - sum(factors[key] for key in off)
            adjusted = unadjusted + net
            saved_forecast = float(row["forecast_sell_in"])
            result.append({"product": row["product"], "date": row["date"].strftime("%Y-%m-%d"),
                           "unadjusted": unadjusted, "families": families, "factors": factors,
                           "net_events": net, "adjusted": adjusted, "saved_forecast": saved_forecast,
                           "clipped": abs(unadjusted + sum(families.values()) - saved_forecast) > 1e-6,
                           "model": "calendar_ridge"})
        factors = [{"id": key, "label": label, "on": key not in off,
                    "total": sum(r["factors"][key] for r in result)} for key, (_, label) in FACTORS.items()]
        return {**self.context(), "rows": result, "factors": factors, "off": sorted(off),
                "note": "Unadjusted is the same fitted model with its event terms removed, "
                        "not a separately fitted model. Event effects are associations, not causes."}

    def headline(self, product=None):
        products = []
        ranking = self.tables["ranking"]
        usable, skips = self.usable_products(product, flat=True)
        for p in usable:
            rows = ranking.loc[ranking["product"].eq(p)].set_index("model")
            if "flat_split" not in rows.index:
                raise NoForecast()
            name = self.selected(p)
            error, flat = float(rows.loc[name, "wape"]), float(rows.loc["flat_split", "wape"])
            diff = error - flat
            outcome = "better" if diff <= -0.5 else "worse" if diff >= 0.5 else "tie"
            comparison = {"better": "lower than an equal split", "worse": "higher than an equal split",
                          "tie": "a tie"}[outcome]
            simple = rows.loc[rows.index.isin(["seasonal_naive", "rolling_mean", "flat_split"])].dropna(subset=["wape"])
            simple_name = simple.wape.idxmin() if len(simple) else None
            points = int(rows.loc[name, "points"])
            unit = "months" if self.data.frequency == "monthly" else "weeks"
            frequency = self.data.frequency
            sentence = (f"On {unit} the model never saw, the {plain_name(name, frequency)} had an error of "
                        f"{error:.2f}% against {flat:.2f}% for an equal monthly split ({comparison}), "
                        f"over {points} test periods.")
            products.append({"product": p, "model": name, "model_name": plain_name(name, frequency),
                             "metric": "wape", "model_error_percent": error, "flat_error_percent": flat,
                             "sentence": sentence, "points": points, "outcome": outcome,
                             "best_simple_method": simple_name,
                             "best_simple_method_name": plain_name(simple_name, frequency) if simple_name else None,
                             "recommended_method": recommended_method(p, self.data.frequency),
                             "applied_methods": self.applied_methods(p),
                             "best_simple_error_percent": float(simple.loc[simple_name, "wape"]) if simple_name else None})
        return {**self.context(), "products": products, "skips": skips,
                "method": "Sum of absolute errors divided by sum of absolute actuals on identical held-out "
                "periods. Flat monthly amount is estimated from training history only. "
                "Overlapping folds score each origin separately. Winner selection reuses this backtest."}

    def narrative(self, product=None):
        headlines = self.headline(product)
        phased = self.phasing(product=product)
        sentences = []
        phase_map = {p["product"]: p for p in phased["products"]}
        for h in headlines["products"]:
            p = phase_map[h["product"]]
            peak = max(p["months"], key=lambda m: m["percent"])
            sentences.append(f"For {h['product']}, " + h["sentence"][0].lower() + h["sentence"][1:] +
                f" The next 12-month forecast uses the {plain_name(p['model'], self.data.frequency)}, with its largest "
                f"monthly share in {pd.Timestamp(peak['date']):%B %Y} at {peak['percent']:.2f}%.")
        sentences.append("Sell-out and stock drivers are model projections, and calendar effects are "
                         "associations rather than proven causes.")
        if self.assumptions:
            sentences.append("The optional Australian event calendar is an assumption.")
        if any(h["outcome"] in {"tie", "worse"} for h in headlines["products"]):
            sentences.append("An equal monthly split is not beaten on these test periods.")
        return {**self.context(), "paragraph": " ".join(sentences), "skips": phased["skips"]}

    def scenario(self, changes, annual_total=100000000, product=None):
        from bench import forecast_window
        from .data import make_future
        from .models import safe_forecast, Flow
        results = []
        usable, skips = self.usable_products(product, flow=True)
        selected = self.selected_models(product)
        for p in usable:
            frame = self.data.products[p]
            dates, _, _ = forecast_window(frame, self.data.frequency)
            self.driver_rows(p)  # Require a valid base FLOW forecast.
            calendar = (self.calendar.copy() if self.calendar is not None else
                        frame[[c for c in frame if c.startswith("event_")]].reindex(
                            frame.index.append(dates), fill_value=0).astype(float))
            calendar = calendar.reindex(calendar.index.union(dates)).fillna(0)
            for event in changes.get("event_changes", []):
                column = "event_" + event["event"].removeprefix("event_")
                if column not in calendar or column not in frame:
                    raise ValueError(f"Event {event['event']!r} has no historical feature; map it before a run")
                mask = (calendar.index.month == event["month"]) & (calendar.index > frame.index[-1])
                if event.get("year") is not None:
                    mask &= calendar.index.year == event["year"]
                if not mask.any():
                    raise ValueError("Event month/year falls outside the forecast calendar")
                if event["action"] == "remove":
                    calendar.loc[mask, column] = 0
                else:
                    # One occurrence in the month; historical regression supplies lead/lag associations.
                    calendar.loc[calendar.index[mask][0], column] = 1
            future = make_future(frame, dates, self.data.frequency, calendar)
            fitted = safe_forecast(Flow(), frame, future, self.data.frequency)
            if fitted.skipped:
                raise NoStockData()
            drivers = fitted.drivers.copy()
            stock = float(frame.soh.iloc[-1])
            values = []
            for date, row in drivers.iterrows():
                active = changes.get("month") is None or date.month == changes["month"]
                demand = float(row.sell_out) * (1 + changes.get("sell_out_shock_percent", 0) / 100 if active else 1)
                cover = changes.get("target_cover_weeks") if active else None
                cover = float(row.target_cover_weeks if cover is None else cover)
                weeks = 52 / 12 if self.data.frequency == "monthly" else 1
                if "doh" in frame and self.data.frequency == "monthly":
                    weeks = date.days_in_month / 7
                target = cover * demand / weeks
                opening = stock
                order = max(0, demand + target - opening)
                stock = opening + order - demand
                values.append(order)
                drivers.loc[date, ["sell_out", "opening_stock", "target_stock", "projected_stock",
                    "stock_adjustment", "target_cover_weeks", "opening_cover_weeks"]] = [
                        demand, opening, target, stock, order-demand, cover, opening / max(demand/weeks, 1e-8)]
            _, base = self.monthly(p, "flow")
            _, scenario = self.monthly(p, "flow", pd.Series(values, index=dates))
            bp, sp = split_total(base, 100), split_total(scenario, 100)
            ba, sa = split_total(base, annual_total), split_total(scenario, annual_total)
            results.append({"product": p, "model": "flow", **selected_model_fields(selected[p], self.data.frequency), "months": [
                {"date": d.strftime("%Y-%m-%d"), "base_forecast": float(base.iloc[i]),
                 "scenario_forecast": float(scenario.iloc[i]), "base_percent": bp[i],
                 "scenario_percent": sp[i], "base_amount": ba[i], "scenario_amount": sa[i],
                 "delta_amount": sa[i] - ba[i]} for i, d in enumerate(base.index)],
                 "base_drivers": self.driver_rows(p),
                 "drivers": self.driver_rows(p, rows=drivers, calendar=calendar)})
        return {**self.context(), "products": results, "changes": changes, "skips": skips,
                "selected_models": selected,
                "interpretation": "What-if assumptions applied to the stock-aware forecast, independent of the best model. "
                "Event effects use historical associations. Base case and backtest are unchanged."}

    def excel(self, annual_total=100000000, product=None, commentary=None,
              scenario_result=None, scenario_changes=None, price=None):
        from openpyxl import Workbook
        from openpyxl.styles import Font, PatternFill, Alignment
        from openpyxl.utils import get_column_letter
        from .models import FlatSplit
        from .data import make_future
        book = Workbook()
        book.remove(book.active)
        frequency = self.data.frequency
        forecast_rows, phasing_rows, driver_rows, accuracy_rows, revenue_rows = [], [], [], [], []
        phased = self.phasing(annual_total, product=product)
        for p in phased["products"]:
            product_name, name = p["product"], p["model"]
            method = plain_name(name, frequency)
            frame = self.data.products[product_name]
            table = self.tables["forecasts"]
            rows = table.loc[table["product"].eq(product_name) & table.model.eq(name)]
            dates = pd.DatetimeIndex(rows.date)
            flat = FlatSplit().forecast(frame, make_future(frame, dates, frequency), frequency).values
            months = {pd.Timestamp(m["date"]).to_period("M"): m for m in p["months"]}
            raw = rows.groupby(dates.to_period("M")).forecast_sell_in.agg(["sum", "count"])
            for i, row in enumerate(rows.to_dict("records")):
                period = row["date"].to_period("M")
                month = months.get(period)
                final, overridden = row["forecast_sell_in"], False
                if month is not None:
                    # Overrides and a named split method change the month's total, so its periods are rescaled to the Phasing units.
                    total, count = raw.loc[period]
                    final = row["forecast_sell_in"] * month["forecast"] / total if total > 0 else month["forecast"] / count
                    overridden = month["overridden"]
                forecast_rows.append([product_name, row["date"].to_pydatetime(), frequency, method,
                    row.get("unadjusted", row["forecast_sell_in"]), row["forecast_sell_in"],
                    row.get("lower_80"), row.get("upper_80"), float(flat[i]), float(final), overridden])
            for row in p["months"]:
                date = pd.Timestamp(row["date"]).to_pydatetime()
                phasing_rows.append([product_name, date, method,
                    row["percent"]/100, row["amount"], row["flat_percent"]/100, row["flat_amount"],
                    row["historical_percent"]/100, row["historical_amount"], row["overridden"],
                    row["engine_share"]/100, row["override"]["reason"] if row["override"] else None,
                    row["forecast"]])
                if price is not None:
                    revenue_rows.append([product_name, date, method, row["forecast"], price, row["forecast"] * price])
            flow = self.tables["flow_drivers"]
            product_flow = flow.loc[flow["product"].eq(product_name)] if len(flow) else pd.DataFrame()
            if len(product_flow):
                for row in product_flow.to_dict("records"):
                    line = (f"Projected sell-out {row['sell_out']:,.0f} plus stock adjustment "
                            f"{row['stock_adjustment']:+,.0f}; target cover {row['target_cover_weeks']:.2f} "
                            f"weeks; opening stock {row['opening_stock']:,.0f}; "
                            f"projected closing stock {row['projected_stock']:,.0f}.")
                    interpretation = "Stock-aware forecast estimate"
                    if self.assumptions:
                        interpretation += "; optional Australian calendar assumptions, not confirmed product events"
                    driver_rows.append([product_name, row["date"].to_pydatetime(), line, interpretation])
            else:
                driver_rows.append([product_name, None, NO_STOCK, "Unavailable"])
            rank = self.tables["ranking"]
            pr = rank.loc[rank["product"].eq(product_name)]
            naive = pr.loc[pr.model.eq("seasonal_naive"), "wape"]
            for row in pr.to_dict("records"):
                accuracy_rows.append([product_name, plain_name(row["model"], frequency), row.get("rank"),
                    row["wape"]/100, float(naive.iloc[0])/100 if len(naive) else None, row["mae"], row["rmse"],
                    row["bias"], row["points"], row["runtime_seconds"]])
        # Column kinds: text, date, num, pct (fraction shown as %), money, bool.
        definitions = [
            ("Forecast", [("Product", "text"), ("Period", "date"), ("Frequency", "text"), ("Method", "text"),
                          ("Unadjusted forecast", "num"), ("Adjusted forecast", "num"), ("Lower", "num"),
                          ("Upper", "num"), ("Flat baseline", "num"), ("Final forecast", "num"),
                          ("Overridden", "bool")], forecast_rows),
            ("Phasing", [("Product", "text"), ("Month", "date"), ("Method", "text"),
                         ("Percent", "pct"), ("Amount", "money"), ("Flat percent", "pct"), ("Flat amount", "money"),
                         ("Historical percent", "pct"), ("Historical amount", "money"), ("Overridden", "bool"),
                         ("Engine percent", "pct"), ("Override reason", "text"), ("Forecast units", "num")],
             phasing_rows),
            ("Drivers", [("Product", "text"), ("Period", "date"), ("Explanation", "wrap"),
                         ("Interpretation", "wrap")], driver_rows),
            ("Accuracy", [("Product", "text"), ("Method", "text"), ("Rank", "num"), ("WAPE", "pct"),
                          ("Same period last year WAPE", "pct"), ("MAE", "num"), ("RMSE", "num"), ("Bias", "num"),
                          ("Points", "num"), ("Runtime seconds", "num")], accuracy_rows)]
        if price is not None:
            definitions.append(("Revenue", [("Product", "text"), ("Month", "date"), ("Method", "text"),
                                            ("Forecast units", "num"), ("Assumed price per unit", "money"),
                                            ("Revenue at assumed price", "money")], revenue_rows))
        formats = {"pct": "0.00%", "money": '"$"#,##0.00;[Red]("$"#,##0.00)', "num": '#,##0.00;[Red](#,##0.00)'}
        for name, columns, rows in definitions:
            sheet = book.create_sheet(name)
            headers = [header for header, _ in columns]
            sheet.append(headers)
            for row in rows:
                sheet.append([None if isinstance(v, float) and not np.isfinite(v) else v for v in row])
            sheet.freeze_panes = "A2"
            sheet.auto_filter.ref = sheet.dimensions
            for cell in sheet[1]:
                cell.font = Font(bold=True, color="FFFFFF")
                cell.fill = PatternFill("solid", fgColor="174A5B")
            for cells in sheet.iter_rows(min_row=2):
                for cell in cells:
                    kind = columns[cell.column - 1][1]
                    if isinstance(cell.value, str):
                        cell.data_type = "s"  # Uploaded identifiers are text, never Excel formulas.
                    elif isinstance(cell.value, (float, int)) and not isinstance(cell.value, bool):
                        cell.number_format = formats.get(kind, formats["num"])
                    elif hasattr(cell.value, "year"):
                        cell.number_format = "yyyy-mm-dd"
                    cell.alignment = Alignment(vertical="top", wrap_text=kind == "wrap")
            for i, header in enumerate(headers, 1):
                sheet.column_dimensions[get_column_letter(i)].width = 95 if header == "Explanation" else max(18, len(header)+2)
        # The run id lives in the file properties, not in any visible cell.
        book.properties.description = f"Run {self.run_id}. " + " ".join(self.assumptions + self.context()["notices"])
        if commentary is not None:
            sheet = book.create_sheet("Commentary")
            sheet.append(["Commentary (edited by analyst)"])
            sheet.append([commentary])
            last = max(f.index.max() for f in self.data.products.values())
            sheet.append([f"Source: ForecastIQ forecast, orders to {last:%B %Y}"])
        if scenario_result is not None:
            sheet = book.create_sheet("Scenario")
            sheet.append(["Conditional scenario, not an expected outcome"])
            sheet.append([json.dumps(scenario_changes, sort_keys=True, allow_nan=False)])
            sheet.append(["Product", "Date", "Base forecast (units)", "Scenario forecast (units)", "Delta (units)"])
            for p in scenario_result["products"]:
                for row in p["months"]:
                    sheet.append([p["product"], row["date"], row["base_forecast"], row["scenario_forecast"],
                                  row["scenario_forecast"] - row["base_forecast"]])
        for name in ["Commentary", "Scenario"]:
            if name in book.sheetnames:
                for cells in book[name]:
                    for cell in cells:
                        if isinstance(cell.value, str):
                            cell.data_type = "s"
        return book

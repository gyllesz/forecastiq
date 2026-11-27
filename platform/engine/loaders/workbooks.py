"""Read the three source workbooks (orders, pharmacy sales, wholesaler stock) without altering them."""
from dataclasses import dataclass
import hashlib
from pathlib import Path

import numpy as np
import pandas as pd

from forecastbench.data import Dataset


def tidy_invoices(raw):
    raw = raw.copy()
    raw.columns = raw.columns.str.strip()
    mapping = {"Posting Date": "date", "Document Type": "doc_type", "Quantity": "quantity",
               "Material #": "sku", "Customer Account: Name 1": "customer",
               "Profit Center: Short Text2": "brand"}
    missing = set(mapping) - set(raw)
    if missing:
        raise ValueError(f"Missing invoice fields: {sorted(missing)}")
    lines = raw[list(mapping)].rename(columns=mapping)
    lines.date = pd.to_datetime(lines.date, errors="raise")
    lines.quantity = pd.to_numeric(lines.quantity, errors="raise")
    if lines[["date", "quantity", "sku", "brand", "doc_type"]].isna().any().any():
        raise ValueError("Invoices have missing dates, quantities, SKU, brand or document type")
    if not np.isfinite(lines.quantity).all():
        raise ValueError("Invoice quantities must be finite")
    for kind, wrong in [("RV", lines.quantity > 0), ("CV", lines.quantity < 0)]:
        if (lines.doc_type.eq(kind) & wrong).any():
            raise ValueError(f"Unexpected {kind} quantity sign; review accounting policy")
    if "Unit of Measure" in raw:
        invalid = lines.doc_type.isin(["RV", "CV"]) & lines.quantity.ne(0) & raw["Unit of Measure"].ne("EA")
        if invalid.any():
            raise ValueError("Nonzero RV/CV quantities must be EA units")
    audit = []
    for kind, g in lines.groupby("doc_type"):
        audit.append({"doc_type": kind, "lines": len(g), "negative": int(g.quantity.lt(0).sum()),
                      "positive": int(g.quantity.gt(0).sum()), "zero": int(g.quantity.eq(0).sum()),
                      "quantity_sum": float(g.quantity.sum()),
                      "first_posting": g.date.min().date(), "last_posting": g.date.max().date(),
                      "brands": g.brand.nunique(),
                      "missing_customer": int(g.customer.isna().sum()),
                      "policy": "gross orders" if kind == "RV" else "returns separately" if kind == "CV"
                      else "excluded: non-order journal/uncertain movement"})
    lines = lines.loc[lines.doc_type.isin(["RV", "CV"])].copy()
    lines.customer = lines.customer.fillna("UNASSIGNED").astype(str).str.strip()
    lines.sku = lines.sku.astype(str).str.strip()
    lines.brand = lines.brand.astype(str).str.strip()
    lines["sell_in"] = np.where(lines.doc_type.eq("RV"), -lines.quantity, 0.)
    lines["returns"] = np.where(lines.doc_type.eq("CV"), lines.quantity, 0.)
    lines["net_sell_in"] = lines.sell_in - lines.returns
    return lines, pd.DataFrame(audit)


def tidy_wide(raw, role, catalog):
    """Dates are in row one, field labels in row two; blanks stay unknown."""
    raw = raw.copy()
    dates = {}
    for column, value in raw.iloc[0].items():
        if isinstance(value, (pd.Timestamp, __import__("datetime").datetime)):
            dates[column] = pd.Timestamp(value).to_period("M").to_timestamp()
    if not dates:
        raise ValueError("Wide workbook has no date headers")
    rows = []
    for record in raw.iloc[2:].itertuples(index=False, name=None):
        if pd.isna(record[1]):
            continue
        sku = str(record[1]).strip()
        brand = catalog.get(sku)
        if brand is None and pd.notna(record[0]):
            brand = str(record[0]).strip()
        if brand is None:
            raise ValueError(f"No catalog brand for {sku}")
        if pd.notna(record[0]) and str(record[0]).strip() != brand:
            raise ValueError(f"Brand/catalog mismatch for {sku}")
        for column, date in dates.items():
            value = pd.to_numeric(pd.Series([record[column]]), errors="raise").iloc[0]
            if pd.notna(value) and (not np.isfinite(value) or value < 0):
                raise ValueError(f"{role}: negative/nonfinite value for {sku}, {date:%Y-%m}")
            rows.append({"date": date, "brand": brand, "sku": sku, role: value})
    out = pd.DataFrame(rows)
    if out.duplicated(["date", "sku"]).any():
        raise ValueError(f"Duplicate {role} SKU/month rows")
    return out


def aggregate_invoices(lines, frequency):
    frame = lines.copy()
    frame["date"] = (frame.date.dt.to_period("W-SUN").dt.start_time if frequency == "weekly"
                     else frame.date.dt.to_period("M").dt.start_time)
    dates = pd.date_range(frame.date.min(), frame.date.max(), freq="W-MON" if frequency == "weekly" else "MS")
    keys = ["brand", "sku", "customer"]
    values = ["sell_in", "returns", "net_sell_in"]
    grouped = frame.groupby(keys + ["date"], observed=True)[values].sum()
    chunks = []
    for key, part in grouped.groupby(level=keys, sort=True):
        complete = part.droplevel(keys).reindex(dates, fill_value=0).rename_axis("date").reset_index()
        for column, value in zip(keys, key):
            complete[column] = value
        chunks.append(complete)
    return pd.concat(chunks, ignore_index=True)


def brand_inventory(sku_inventory):
    frame = sku_inventory.copy()
    frame["soh"] = frame.doh * frame.sell_out / frame.date.dt.days_in_month
    rows = []
    for (brand, date), g in frame.groupby(["brand", "date"], sort=True):
        sell_out = g.sell_out.sum() if g.sell_out.notna().all() else np.nan
        stock = g.soh.sum() if g.soh.notna().all() else np.nan
        daily = sell_out / date.days_in_month
        rows.append({"brand": brand, "date": date, "sell_out": sell_out, "soh": stock,
                     "doh": stock / daily if daily > 0 else np.nan,
                     "inventory_skus": len(g), "complete_skus": int(g.soh.notna().sum())})
    return pd.DataFrame(rows)


def australian_calendar(start, end, frequency):
    import holidays
    start, end = pd.Timestamp(start), pd.Timestamp(end)
    daily = pd.DataFrame(index=pd.date_range(start.normalize(), end.normalize(), freq="D"))
    years = range(start.year, end.year + 1)
    # PUBLIC excludes NSW bank holidays and optional regional observances.
    for state in ["ACT", "NSW", "NT", "QLD", "SA", "TAS", "VIC", "WA"]:
        calendar = holidays.Australia(years=years, subdiv=state, categories=holidays.PUBLIC)
        daily[f"event_holiday_{state}"] = [int(d.date() in calendar) for d in daily.index]
    national = holidays.Australia(years=years, categories=holidays.PUBLIC)
    daily["event_holiday_national"] = [int(d.date() in national) for d in daily.index]
    for column, month, day in [("eofy", 6, 30), ("christmas", 12, 25), ("boxing_day", 12, 26),
                               ("pbs_april", 4, 1), ("pbs_october", 10, 1)]:
        daily[f"event_{column}"] = ((daily.index.month == month) & (daily.index.day == day)).astype(float)
    daily["event_december"] = (daily.index.month == 12).astype(float)
    if frequency == "monthly":
        return daily.resample("MS").max()
    daily["period"] = daily.index.to_period("W-SUN").start_time
    return daily.groupby("period").max().rename_axis("date")


def detect_purchase_cycles(lines):
    rows = []
    for customer, g in lines.loc[lines.sell_in.gt(0)].groupby("customer"):
        dates = pd.DatetimeIndex(sorted(g.date.dt.normalize().unique()))
        gaps = np.diff(dates).astype("timedelta64[D]").astype(int)
        weekday = pd.Series(dates.day_name()).value_counts()
        median = float(np.median(gaps)) if len(gaps) else np.nan
        regularity = float(np.mean(np.abs(gaps - median) <= 1)) if len(gaps) else 0
        rows.append({"customer": customer, "order_days": len(dates), "median_gap_days": median,
                     "dominant_weekday": weekday.index[0], "weekday_share": float(weekday.iloc[0]/len(dates)),
                     "gap_regularity": regularity, "gap_p10": float(np.quantile(gaps, .1)) if len(gaps) else np.nan,
                     "gap_p90": float(np.quantile(gaps, .9)) if len(gaps) else np.nan,
                     "rhythm": ("weekly" if 6 <= median <= 8 else "fortnightly" if 13 <= median <= 15
                                else "irregular/multiple order days"),
                     "interpretation": "Invoice posting-day proxy, not confirmed order schedule"})
    return pd.DataFrame(rows)


@dataclass
class SourceData:
    lines: pd.DataFrame
    audit: pd.DataFrame
    weekly: pd.DataFrame
    monthly: pd.DataFrame
    inventory: pd.DataFrame
    sell_out: pd.DataFrame
    doh: pd.DataFrame
    cycles: pd.DataFrame
    sources: dict
    catalog: dict
    as_of: str | None = None

    def cut(self, as_of):
        """A copy holding only data dated on or before the end of month `as_of` ("YYYY-MM").

        Weekly orders keep only complete weeks ending by that month end, so no day after
        the cutoff enters a weekly total.
        """
        month = pd.Period(as_of, freq="M")
        start, end = month.start_time, month.end_time.normalize()
        lines = self.lines.loc[self.lines.date <= end].copy()
        return SourceData(
            lines=lines, audit=self.audit,
            weekly=self.weekly.loc[self.weekly.date + pd.Timedelta(days=6) <= end].copy(),
            monthly=self.monthly.loc[self.monthly.date <= start].copy(),
            inventory=self.inventory.loc[self.inventory.date <= start].copy(),
            sell_out=self.sell_out.loc[self.sell_out.date <= start].copy(),
            doh=self.doh.loc[self.doh.date <= start].copy(),
            cycles=detect_purchase_cycles(lines), sources=self.sources, catalog=self.catalog,
            as_of=str(month))

    def dataset(self, frequency, brands=None, *, inventory_only=False):
        orders = self.weekly if frequency == "weekly" else self.monthly
        grouped = orders.groupby(["brand", "date"])[["sell_in", "returns", "net_sell_in"]].sum()
        products = {}
        for brand, group in grouped.groupby(level="brand"):
            if brands and brand not in brands:
                continue
            frame = group.droplevel("brand")[["sell_in"]].copy()
            if frequency == "weekly":
                # Remove the final week if it extends beyond the invoice export year.
                year_end = pd.Timestamp(self.lines.date.max().year, 12, 31)
                frame = frame.loc[frame.index + pd.Timedelta(days=6) <= year_end]
                by_customer = orders.loc[orders.brand.eq(brand)].pivot_table(
                    index="date", columns="customer", values="sell_in", aggfunc="sum", fill_value=0)
                by_customer.columns = ["customer_" + str(c) for c in by_customer]
                frame = frame.join(by_customer)
            else:
                aux = self.inventory.loc[self.inventory.brand.eq(brand)].set_index("date")
                frame = frame.join(aux[["sell_out", "doh", "soh"]])
                if inventory_only:
                    frame = frame.dropna(subset=["sell_out", "doh", "soh"])
                    expected = pd.date_range(frame.index.min(), frame.index.max(), freq="MS") if len(frame) else []
                    if len(frame) and not frame.index.equals(expected):
                        raise ValueError(f"{brand}: inventory-only history must be contiguous")
            if len(frame) < 3:
                continue
            products[brand] = frame
        return Dataset(products, frequency, frequency, [
            "Target is gross RV wholesaler orders. CV returns retained separately; SA/JV/JR excluded.",
            "Weeks begin Monday; final incomplete export week excluded. Missing order periods are zero "
            "conditional on the invoice export being complete.",
            "Monthly sell-out/DOH blanks remain unknown. No weekly sell-out or inventory is invented.",
            "State calendars are macro covariates; customer states are unavailable.",
        ])



def load_workbooks(directory):
    directory = Path(directory)
    purchases = directory / "orders.xlsx"
    sales = directory / "pharmacy-sales.xlsx"
    stock = directory / "wholesaler-stock.xlsx"
    raw = pd.read_excel(purchases, sheet_name="Units sold 2023-2025")
    lines, audit = tidy_invoices(raw)
    catalog_frame = pd.read_excel(purchases, sheet_name="SKU Catalog")
    if catalog_frame["Material #"].duplicated().any():
        raise ValueError("Duplicate SKU catalog entries")
    catalog = dict(zip(catalog_frame["Material #"], catalog_frame["Profit Center"]))
    for sku, brand in lines[["sku", "brand"]].drop_duplicates().itertuples(index=False):
        if sku not in catalog or catalog[sku] != brand:
            raise ValueError(f"Invoice/catalog brand mismatch: {sku}")
    sell_out = tidy_wide(pd.read_excel(sales, sheet_name="WS Sales", header=None), "sell_out", catalog)
    doh = tidy_wide(pd.read_excel(stock, sheet_name="WS SOH", header=None), "doh", catalog)
    inventory = brand_inventory(sell_out.merge(doh, on=["date", "brand", "sku"], how="outer", validate="1:1"))
    sources = {p.name: {"file": p.name, "bytes": p.stat().st_size,
                        "sha256": hashlib.sha256(p.read_bytes()).hexdigest()} for p in [purchases, sales, stock]}
    return SourceData(lines, audit, aggregate_invoices(lines, "weekly"), aggregate_invoices(lines, "monthly"),
                     inventory, sell_out, doh, detect_purchase_cycles(lines), sources, catalog)

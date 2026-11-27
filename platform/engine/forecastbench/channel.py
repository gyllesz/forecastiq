"""Month-level views of the sales channel: what arrived since a run, and why a month was missed.

Every function receives workbook data already cut at the run's as_of month, so nothing
after the cutoff can be read here.
"""
import numpy as np
import pandas as pd

PURCHASES = "orders.xlsx"
SALES = "pharmacy-sales.xlsx"
STOCK = "wholesaler-stock.xlsx"
MISS_NOTES = [
    "Stock is estimated from days on hand and pharmacy sales, not measured.",
    "Pharmacy sales and wholesaler stock are shown as context next to the miss, not as shares of it.",
]
NO_CHANNEL_DATA = "No wholesaler stock data for this brand."


def value(number, decimals=None):
    if number is None or pd.isna(number):
        return None
    number = float(number)
    return round(number, decimals) if decimals is not None else number


def parse_month(text):
    try:
        if not isinstance(text, str) or len(text) != 7:
            raise ValueError
        return pd.Period(text, freq="M")
    except ValueError:
        raise ValueError(f"month must be YYYY-MM, got {text!r}") from None


def above_or_below(difference):
    return f"{abs(round(difference)):,.0f} {'above' if round(difference) >= 0 else 'below'}"


def context_sentence(month, actual, forecast, pharmacy_sales=None, doh_before=None, doh_after=None):
    """The month's orders, pharmacy sales and stock cover side by side. Never splits the miss."""
    name = parse_month(month).start_time.strftime("%B")
    sentence = f"{name} orders were {above_or_below(actual - forecast)} the 3-month average"
    if pharmacy_sales is None:
        return f"{sentence}. {NO_CHANNEL_DATA}"
    sentence += f"; pharmacy sales were {above_or_below(pharmacy_sales - forecast)} it"
    if doh_before is not None and doh_after is not None:
        sentence += f"; wholesaler cover went from {doh_before:.1f} to {doh_after:.1f} days"
    return sentence + "."


def brand_orders(real, product):
    orders = real.monthly.loc[real.monthly.brand.eq(product)]
    return orders.groupby("date").sell_in.sum()


def channel_row(real, product, month):
    rows = real.inventory.loc[real.inventory.brand.eq(product) & real.inventory.date.eq(month.start_time)]
    if rows.empty:
        return {"sell_out": None, "soh": None, "doh": None}
    row = rows.iloc[0]
    return {"sell_out": value(row.sell_out), "soh": value(row.soh), "doh": value(row.doh)}


def arrived(real, products, months):
    """One row per product and month: orders, pharmacy sales, days on hand, estimated stock, files."""
    result = []
    for product in products:
        orders = brand_orders(real, product)
        for month in months:
            period = parse_month(month)
            channel = channel_row(real, product, period)
            ordered = orders.get(period.start_time)
            sources = [PURCHASES] if ordered is not None and not pd.isna(ordered) else []
            if channel["sell_out"] is not None:
                sources.append(SALES)
            if channel["doh"] is not None:
                sources.append(STOCK)
            result.append({"product": product, "month": month, "orders": value(ordered),
                           "pharmacy_sales": channel["sell_out"], "doh": value(channel["doh"], 1),
                           "stock_estimated": value(channel["soh"], 1), "sources": sources})
    return result


def miss(real, product, month):
    """Split month's order miss against the mean of the 3 earlier months into demand, stock, rest."""
    period = parse_month(month)
    orders = brand_orders(real, product)
    if period.start_time not in orders.index:
        raise ValueError(f"No actual orders for {product} in {month} at this run's cutoff")
    earlier = [(period - k).start_time for k in (3, 2, 1)]
    if not all(date in orders.index for date in earlier):
        raise ValueError(f"{product}: the 3 months before {month} are needed for the forecast")
    forecast = round(float(orders.loc[earlier].mean()), 1)
    actual = float(orders.loc[period.start_time])
    now, before = channel_row(real, product, period), channel_row(real, product, period - 1)
    channel = all(v is not None for v in [now["sell_out"], now["soh"], before["soh"]])
    result = {"product": product, "month": month, "forecast_method": "mean3", "forecast": forecast,
              "actual_orders": actual, "pharmacy_sales": now["sell_out"], "demand_part": None,
              "stock_before": value(before["soh"], 1), "stock_after": value(now["soh"], 1),
              "doh_before": value(before["doh"], 1), "doh_after": value(now["doh"], 1),
              "stock_part": None, "unexplained": None, "channel_data": channel}
    if channel:
        # Parts use the displayed (rounded) values so they add up exactly to the actual.
        demand = round(now["sell_out"] - forecast, 1)
        stock = round(result["stock_after"] - result["stock_before"], 1)
        result.update(demand_part=demand, stock_part=stock,
                      unexplained=round(actual - forecast - demand - stock, 1))
    else:
        result.update(pharmacy_sales=None, stock_before=None, stock_after=None)
    lines = real.monthly.loc[real.monthly.brand.eq(product)]
    by_customer = lines.groupby(["customer", "date"]).sell_in.sum().unstack("date")
    customers = []
    for customer, row in by_customer.iterrows():
        actual_c = float(row.get(period.start_time, 0) or 0)
        average = float(np.mean([row.get(date, 0) or 0 for date in earlier]))
        if actual_c == 0 and average == 0:
            continue
        customers.append({"customer": customer, "actual": actual_c, "recent_average": round(average, 1),
                          "difference": round(actual_c - average, 1)})
    result["by_customer"] = sorted(customers, key=lambda c: -abs(c["difference"]))
    first, last = pd.Timestamp(earlier[0]), pd.Timestamp(earlier[-1])
    notes = [f"The forecast is the average of {first:%B} to {last:%B %Y} orders, made at the end of "
             f"{last:%B %Y}."]
    if channel:
        notes += MISS_NOTES
    else:
        notes.append("Pharmacy sales or wholesaler stock are missing for this brand in these months.")
    result["notes"] = notes
    result["stock_explains_miss"] = False
    result["context_sentence"] = context_sentence(
        month, actual, forecast, result["pharmacy_sales"], result["doh_before"], result["doh_after"])
    return result

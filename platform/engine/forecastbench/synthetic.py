"""Inventory targets and stock accounting are generated independently of FLOW fitting."""
import numpy as np
import pandas as pd


def generate_synthetic(frequency="monthly", years=3, seed=42):
    if frequency not in {"monthly", "weekly"} or years not in {2, 3}:
        raise ValueError("Synthetic data supports monthly/weekly and 2/3 years")
    rng = np.random.default_rng(seed)
    monthly = frequency == "monthly"
    periods, freq = (years * 12, "MS") if monthly else (years * 52, "W-SUN")
    dates = pd.date_range("2023-01-01", periods=periods, freq=freq)
    all_dates = pd.date_range(dates[0], periods=periods + (14 if monthly else 60), freq=freq)
    calendar = pd.DataFrame({"date": all_dates, "price_cut": 0, "eofy": 0, "december": 0})
    for year in all_dates.year.unique():
        for month, event in [(4, "price_cut"), (10, "price_cut"), (6, "eofy"), (12, "december")]:
            choices = calendar.index[(all_dates.year == year) & (all_dates.month == month)]
            if len(choices):
                calendar.loc[choices[0], event] = 1
    rows = []
    for product, scale, phase in [("Product A", 1100, 0.0), ("Product B", 680, 0.7)]:
        n = len(all_dates)
        t = np.arange(n)
        year_position = all_dates.dayofyear.to_numpy() / 365.25
        period_weeks = np.repeat(1.0 if not monthly else 52 / 12, n)
        weekly_rate = scale / (52 / 12) * (1 + 0.18 * np.sin(2 * np.pi * year_position + phase))
        weekly_rate *= (1.011 if monthly else 1.0025) ** t
        if monthly:
            weekly_rate *= 1 + 0.22 * (all_dates.month == 12)
        else:
            # Pharmacy demand rises and falls gradually around December, so an
            # inventory reduction never requires impossible negative orders.
            distance = np.minimum(np.abs(all_dates.dayofyear.to_numpy() - 350),
                                  365.25 - np.abs(all_dates.dayofyear.to_numpy() - 350))
            weekly_rate *= 1 + .22 * np.exp(-.5 * (distance / 14) ** 2)
        sell_out = weekly_rate * period_weeks * rng.lognormal(0, 0.008, n)
        cover = np.repeat(5.2 if product == "Product A" else 6.0, n)
        for event, positions in [(c, np.flatnonzero(calendar[c])) for c in ["price_cut", "eofy", "december"]]:
            for pos in positions:
                if monthly:
                    if event == "price_cut":
                        if pos > 0:
                            cover[pos - 1] += 2.0
                        cover[pos] -= 0.7
                    else:
                        cover[pos] += 0.6
                else:
                    magnitude = 2.4 if event == "price_cut" else 1.2
                    for offset, fraction in [(-4, .25), (-3, .5), (-2, .75), (-1, 1),
                                             (0, .75), (1, .5), (2, .25)]:
                        idx = pos + offset
                        if 0 <= idx < n:
                            cover[idx] += magnitude * fraction
        target = cover * (sell_out / period_weeks)
        # Ensure nonnegative orders even during a sharp December demand exit.
        stock = 5.2 * weekly_rate[0]
        for i in range(periods):
            order = max(0.0, sell_out[i] + target[i] - stock)
            stock += order - sell_out[i]
            rows.append({"date": dates[i], "product": product, "sell_in": order,
                         "sell_out": sell_out[i], "soh": stock, "target_soh": target[i],
                         "cover_weeks": cover[i],
                         **{c: int(calendar[c].iloc[i]) for c in ["price_cut", "eofy", "december"]}})
    return pd.DataFrame(rows), calendar

"""Optional schedule proxies, explicitly assumptions rather than product facts."""
import pandas as pd

EVENT_LABELS = {
    "event_pbs_april": "PBS price disclosure schedule proxy (1 April)",
    "event_pbs_october": "PBS price disclosure schedule proxy (1 October)",
    "event_safety_net_stockpiling": "PBS Safety Net stockpiling assumption (November to December)",
    "event_january_dip": "January demand dip assumption",
    "event_supplier_closure": "Christmas supplier closure assumption (24 to 31 December)",
    "event_eofy": "End of financial year (30 June)",
    "event_christmas": "Christmas Day",
    "event_boxing_day": "Boxing Day",
    "event_december": "December",
    "event_holiday_national": "National public holiday",
}


def event_label(column):
    """Plain label for an event column; holidays by state read 'Public holiday (NSW)'."""
    if column in EVENT_LABELS:
        return EVENT_LABELS[column]
    name = column.removeprefix("event_")
    if name.startswith("holiday_"):
        return f"Public holiday ({name.removeprefix('holiday_')})"
    return name.replace("_", " ").capitalize()
CALENDAR_ASSUMPTIONS = [
    "Optional Australian calendar: all features are assumptions, not confirmed product events. "
    "PBS dates do not establish a price change for this product. Safety Net demand and supplier "
    "closures are scenario proxies. Effects are estimated from history, never prescribed."
]


def assumption_calendar(dates, frequency):
    """A weekly date labels the start of its seven-day period, on any weekday."""
    dates = pd.DatetimeIndex(dates)
    daily = pd.DataFrame(index=pd.date_range(dates.min(), dates.max() + pd.Timedelta(days=6), freq="D"))
    index = daily.index
    daily["event_pbs_april"] = ((index.month == 4) & (index.day == 1)).astype(float)
    daily["event_pbs_october"] = ((index.month == 10) & (index.day == 1)).astype(float)
    daily["event_safety_net_stockpiling"] = index.month.isin([11, 12]).astype(float)
    daily["event_january_dip"] = (index.month == 1).astype(float)
    daily["event_supplier_closure"] = ((index.month == 12) & (index.day >= 24)).astype(float)
    daily["event_eofy"] = ((index.month == 6) & (index.day == 30)).astype(float)
    if frequency == "monthly":
        return daily.resample("MS").max().reindex(dates).fillna(0)
    return pd.DataFrame([daily.loc[d:d + pd.Timedelta(days=6)].max() for d in dates], index=dates)

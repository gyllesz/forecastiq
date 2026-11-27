"""Plain-language names for methods, factors and events.

Text shown to users never carries an internal id (rolling_mean, calendar_ridge, public_holidays,
a run uuid). Ids stay in data fields; every sentence goes through these names.
"""
import re

FACTOR_NAMES = {
    "public_holidays": "public holidays",
    "eofy": "end of financial year",
    "year_end": "December and Christmas",
    "pbs_price_changes": "PBS price changes",
}

# id: (name, one plain sentence). {unit} is month or week, {n} the number of periods in a mean.
CATALOG = {
    "seasonal_naive": ("same {unit} last year", "Repeats what was ordered in the same {unit} last year."),
    "sf_seasonal_naive": ("same {unit} last year", "Repeats what was ordered in the same {unit} last year."),
    "rolling_mean": ("{recent} average", "Repeats the average of recent orders."),
    "flat_split": ("equal split", "Spreads a typical monthly order level evenly across the months."),
    "equal_split": ("equal split", "Gives every month the same share of the year."),
    "last_year_shape": ("last year's shape", "Repeats last year's monthly pattern of orders."),
    "naive": ("last {unit}'s orders", "Repeats the most recent {unit}'s orders."),
    "ses": ("smoothed recent level", "Averages past orders, giving the most recent ones more weight."),
    "holt": ("smoothed trend", "Smooths the recent level and the direction orders are heading."),
    "damped": ("damped trend", "Smooths the recent level and a trend that fades over time."),
    "theta": ("level and trend blend", "Blends the long-run trend with the recent level of orders."),
    "ets": ("seasonal smoothing", "Smooths the level, trend and yearly pattern of past orders."),
    "arima": ("autoregressive forecast", "Projects orders from how recent orders followed earlier ones."),
    "comb": ("blend of three smoothing methods",
             "Averages simple smoothing, trend smoothing and damped trend smoothing."),
    "sarimax": ("regression on sales and stock", "Projects orders from past orders, pharmacy sales and stock."),
    "flow": ("stock-aware forecast",
             "Forecasts pharmacy sales, then orders enough to move wholesaler stock toward its usual cover."),
    "flow_damped": ("stock-aware forecast",
                    "Takes recent pharmacy sales and closes a quarter of the gap to usual wholesaler stock each month."),
    "prophet": ("trend and season forecast", "Fits a trend and a yearly pattern to past orders."),
    "lightgbm": ("machine-learning forecast", "Learns from recent orders and the calendar with decision trees."),
    "chronos": ("pretrained forecasting model", "A pretrained model that reads the order history."),
    "chronos_covariates": ("pretrained forecasting model with sales and stock",
                           "A pretrained model that reads orders, pharmacy sales, stock and the calendar."),
    "timesfm": ("pretrained forecasting model", "A pretrained model that reads the order history."),
    "autogluon": ("automatic ensemble", "Tries several simple forecasts and blends them."),
    "calendar_ridge": ("calendar pattern",
                       "Learns how past orders moved around holidays, the end of the financial year and December."),
    "purchase_cycle": ("customer ordering rhythm", "Projects each customer's usual 1, 2 or 4-week order cycle."),
    "sf_autoets": ("automatic smoothing", "Picks the best smoothing method for the order history."),
    "sf_autoarima": ("automatic autoregressive forecast", "Picks the best autoregressive model for the order history."),
    "sf_mstl": ("seasonal trend split", "Separates the yearly pattern from the trend and projects both."),
}
MEAN = re.compile(r"^mean_(\d+)$")
LWMA = re.compile(r"^lwma_(\d+)$")
MEDIAN = re.compile(r"^median_(\d+)$")
WINDOWED = re.compile(r"^(ses|holt|damped|comb)_w(\d+)$")
WINDOWED_NAMES = {"ses": "smoothed level", "holt": "smoothed trend", "damped": "damped trend", "comb": "average of three smoothing methods"}
COMBINE = re.compile(r"^(mean|median)\((.+)\)$")
UUID = r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"


def unit(frequency):
    return "week" if frequency == "weekly" else "month"


def split_members(text):
    """Members of mean(a,b,c) or median(a,b,c); nesting is not supported."""
    members = [part.strip() for part in text.split(",")]
    if len(members) < 2 or any(not m or "(" in m or ")" in m for m in members):
        raise ValueError(f"A combination needs two or more plain method ids, got {text!r}")
    return members


def describe(model_id, frequency="monthly"):
    """(name, sentence) of a method id in plain words."""
    u = unit(frequency)
    if model_id in CATALOG:
        name, sentence = CATALOG[model_id]
        recent = "12-week" if frequency == "weekly" else "3-month"
        if model_id == "rolling_mean":
            sentence = f"Repeats the average of the last {recent.split('-')[0]} {u}s of orders."
        return name.format(unit=u, recent=recent), sentence.format(unit=u)
    if match := MEAN.match(model_id):
        n = int(match.group(1))
        return f"{n}-{u} average", f"Repeats the average of the last {n} {u}s of orders."
    if match := LWMA.match(model_id):
        n = int(match.group(1))
        return (f"{n}-{u} weighted average",
                f"Averages the last {n} {u}s of orders, giving the most recent ones more weight.")
    if match := MEDIAN.match(model_id):
        n = int(match.group(1))
        return f"{n}-{u} median", f"Repeats the middle value of the last {n} {u}s of orders."
    if match := WINDOWED.match(model_id):
        kind, n = match.group(1), int(match.group(2))
        return (f"{WINDOWED_NAMES[kind]} (last {n} {u}s)",
                f"Follows the recent level and direction of orders, fitted on the last {n} {u}s.")
    if match := COMBINE.match(model_id):
        kind, members = match.group(1), split_members(match.group(2))
        names = [describe(m, frequency)[0] for m in members]
        joined = ", ".join(names[:-1]) + f" and {names[-1]}"
        if kind == "median":
            return f"middle forecast of {joined}", f"Takes the middle forecast of {joined}."
        return f"average of {joined}", f"Averages the forecasts of {joined}."
    raise ValueError(f"Unknown method id {model_id!r}")


def plain_name(model_id, frequency="monthly"):
    """Plain name for any method id; an unrecognised id is described generically, never echoed."""
    try:
        return describe(model_id, frequency)[0]
    except ValueError:
        return "forecast method"


def plain_sentence(model_id, frequency="monthly"):
    try:
        return describe(model_id, frequency)[1]
    except ValueError:
        return "A forecast method."


def factor_name(factor):
    return FACTOR_NAMES.get(factor, factor.replace("_", " "))


_CODE_IDS = sorted({i for i in CATALOG if "_" in i} | {"equal_split", "last_year_shape"} | set(FACTOR_NAMES), key=len,
                   reverse=True)
# Words that are ids in code but also a plain name when spaced ("equal split") are caught only in code form.
_SPACED_IDS = ["rolling mean", "calendar ridge", "flow damped", "flat split", "purchase cycle", "seasonal naive",
               "chronos covariates"]
_WORD_IDS = ["sarimax", "prophet", "lightgbm", "chronos", "timesfm", "autogluon"]
INTERNAL_ID = re.compile(
    r"(?<![A-Za-z0-9_])(?:" + "|".join(
        [re.escape(i) for i in _CODE_IDS] + _SPACED_IDS + _WORD_IDS
        + [r"(?:mean|lwma|median)_\d+", r"(?:ses|holt|damped|comb)_w\d+", r"(?:mean|median)\([a-z_0-9, ]+\)"]) + r")(?![A-Za-z0-9_])"
    + r"|\b" + UUID + r"\b", re.I)
RAW_FLOW = re.compile(r"\bFLOW\b")  # Upper case only: "cash flow" is plain English.


def has_internal_id(text):
    """True when text shows a method id, factor id, run uuid or the raw name FLOW."""
    return bool(INTERNAL_ID.search(text) or RAW_FLOW.search(text))


def humanize(text, frequency="monthly"):
    """Replace ids in a sentence from the engine with plain names."""
    if not isinstance(text, str):
        return text
    ids = sorted(CATALOG, key=len, reverse=True)
    for model_id in ids:
        if "_" in model_id:
            text = re.sub(rf"(?<![\w-]){re.escape(model_id)}(?![\w-])", plain_name(model_id, frequency), text)
    text = re.sub(r"(?<![\w-])(mean|lwma)_(\d+)(?![\w-])",
                  lambda m: plain_name(m.group(0), frequency), text)
    for factor, name in FACTOR_NAMES.items():
        text = re.sub(rf"(?<![\w-]){factor}(?![\w-])", name, text)
    text = re.sub(r"\b[Dd]amped FLOW\b|\bFLOW\b", "stock-aware forecast", text)
    return text

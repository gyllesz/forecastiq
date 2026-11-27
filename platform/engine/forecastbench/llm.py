"""Checked commentary built solely from run outputs, with safe provider fallback."""
from decimal import Decimal, ROUND_HALF_UP
from datetime import datetime
import json
import os
import re
import threading
import time

import httpx

from . import ROOT
from .outputs import OutputUnavailable
from .names import factor_name, has_internal_id, plain_name

PROMPT_VERSION = "3"
ENV_LOADED = False
ENV_LOCK = threading.Lock()
PROVIDERS = ("groq", "cloudflare", "gemini", "openrouter")
PROVIDER_VARS = {
    "groq": ("GROQ_API_KEY",),
    "cloudflare": ("CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN", "CLOUDFLARE_AI_MODEL"),
    "gemini": ("GEMINI_API_KEY",),
    "openrouter": ("OPENROUTER_API_KEY",),
}
SYSTEM_MESSAGE = (
    "Write 2 to 4 sentences, at most 90 words, in plain English for a non-technical "
    "finance reader. Use only the numbers in the JSON and copy them exactly; rounding "
    "is allowed to whole units for units and 1 decimal for percentages. number_types gives "
    "each number's type: 'units' are order units, always written with the word units, never "
    "with a currency sign, 'points' or '%'; 'share_percent' is the month's share of the year's "
    "orders, written with %, never 'market share'; 'percent_error' is a forecast error, written "
    "with % and the word error; 'periods' counts test months or weeks; 'month' is a year inside "
    "a month name. No currency: no price was supplied. Name methods only with the plain names in "
    "the JSON (model_name, forecast.model_name, forecast.family_names): never an id such as "
    "rolling_mean, calendar_ridge, flow_damped or public_holidays, and never a run id. The "
    "selected method's numbers (accuracy, selected_forecast) belong to model_name; the numbers "
    "in 'forecast' belong to the calendar pattern: never give one method's numbers to the "
    "other. Say 'associated with' for event effects, never 'caused', 'driven by', 'because' or "
    "'due to'. Mention only non-zero event families. Say plainly when an equal monthly "
    "split is not beaten (outcome 'tie' or 'worse'). When month_context is present, state "
    "orders against the 3-month average, pharmacy sales against it, and the change in "
    "wholesaler cover in days, side by side. Never say stock added, explained or accounted for "
    "any part of the miss. Make no recommendations beyond what the numbers show. "
    "No em dash. No markdown."
)


def load_env(path):
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except FileNotFoundError:
        return
    for line in lines:
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key, value = key.strip(), value.strip()
        if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
            value = value[1:-1]
        if key:
            os.environ.setdefault(key, value)


def ensure_env():
    global ENV_LOADED
    with ENV_LOCK:
        if not ENV_LOADED:
            load_env(ROOT / ".env")
            ENV_LOADED = True


def configured(provider):
    return all(bool(os.environ.get(variable)) for variable in PROVIDER_VARS[provider])


def provider_model(provider):
    return {
        "groq": "openai/gpt-oss-20b",
        "cloudflare": os.environ.get("CLOUDFLARE_AI_MODEL"),
        "gemini": os.environ.get("GEMINI_MODEL") or "gemini-flash-latest",
        "openrouter": "openrouter/free",
    }[provider]


def build_request(provider, messages):
    model = provider_model(provider)
    if provider == "gemini":
        return (
            f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
            {"x-goog-api-key": os.environ["GEMINI_API_KEY"]},
            {"contents": [{"role": "user", "parts": [
                {"text": "\n\n".join(message["content"] for message in messages)}]}],
             "generationConfig": {"maxOutputTokens": 600}},
        )
    body = {"model": model, "messages": messages}
    if provider == "groq":
        url = "https://api.groq.com/openai/v1/chat/completions"
        body.update(reasoning_effort="low", max_completion_tokens=700)
    elif provider == "cloudflare":
        account = os.environ["CLOUDFLARE_ACCOUNT_ID"]
        url = f"https://api.cloudflare.com/client/v4/accounts/{account}/ai/v1/chat/completions"
        body.update(max_tokens=300, chat_template_kwargs={"enable_thinking": False})
    else:
        url = "https://openrouter.ai/api/v1/chat/completions"
        body.update(max_tokens=800)
    token_variable = "CLOUDFLARE_API_TOKEN" if provider == "cloudflare" else PROVIDER_VARS[provider][0]
    return url, {"Authorization": f"Bearer {os.environ[token_variable]}"}, body


def numeric_leaves(value):
    if isinstance(value, dict):
        for child in value.values():
            yield from numeric_leaves(child)
    elif isinstance(value, list):
        for child in value:
            yield from numeric_leaves(child)
    elif isinstance(value, (int, float)) and not isinstance(value, bool):
        yield Decimal(str(value)).copy_abs()


UNIT_KEYS = {"adjusted", "unadjusted", "net_events", "units", "forecast", "actual_orders",
             "pharmacy_sales", "orders_vs_forecast", "pharmacy_sales_vs_forecast",
             "actual", "recent_average", "difference"}
KEY_TYPES = {"model_error_percent": "percent_error", "flat_error_percent": "percent_error",
             "share_percent": "share_percent", "points": "periods", "year": "month",
             "doh_before": "days", "doh_after": "days"}
MONTHS = ("january|february|march|april|may|june|july|august|september|october|november|december|"
          "jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec")
PERCENT_AFTER = re.compile(r"^\s*(%|percent\b|per cent\b)", re.I)
CURRENCY = re.compile(r"[$\u20ac\u00a3\u00a5]|\b(AUD|USD|NZD|EUR|GBP)\b|\b(dollars?|cents?)\b", re.I)


def numeric_paths(value, path=()):
    """Path tuple of every numeric leaf, skipping the number_types annotation itself."""
    if isinstance(value, dict):
        for key, child in value.items():
            if key != "number_types":
                yield from numeric_paths(child, path + (key,))
    elif isinstance(value, list):
        for i, child in enumerate(value):
            yield from numeric_paths(child, path + (i,))
    elif isinstance(value, (int, float)) and not isinstance(value, bool):
        yield ".".join(map(str, path))


def type_of(path):
    keys = [k for k in path.split(".") if not k.isdigit()]
    if "families" in keys[:-1] or keys[-1] in UNIT_KEYS:
        return "units"
    return KEY_TYPES.get(keys[-1])


def number_types(facts):
    """Type of every number in the facts. A number without a type is never accepted in text."""
    return {path: kind for path in numeric_paths(facts) if (kind := type_of(path))}


def owner_of(path):
    parts = path.split(".")
    if parts[0] == "forecast":
        return "calendar" if "families" in parts else "calendar_named"
    if parts[0] in {"accuracy", "selected_forecast", "share_percent"}:
        return "selected"
    return None


def leaf(facts, path):
    value = facts
    for key in path.split("."):
        value = value[int(key)] if isinstance(value, list) else value[key]
    return value


def wording_fits(kind, before, after, sentence):
    lower = sentence.lower()
    percent = bool(PERCENT_AFTER.match(after))
    if kind == "units":
        return not percent and not re.match(r"^\s*(points?|pts|bps)\b", after, re.I)
    if kind == "percent_error":
        return percent and "market" not in lower and bool(re.search(r"error|miss|accura|wape|off by", lower))
    if kind == "share_percent":
        return (percent and "market" not in lower
                and bool(re.search(r"share|of the year|of annual|of the annual|of the year's", lower)))
    if kind == "periods":
        return bool(re.match(r"^\s*(test\s+)?(periods?|months?|weeks?|folds?)\b", after, re.I))
    if kind == "days":
        # "4.5 days", or "from 4.5 to 17.8 days": the first figure's unit follows the second.
        return bool(re.match(r"^\s*(days?\b|to\s+\d[\d,]*(?:\.\d+)?\s*days?\b)", after, re.I))
    if kind == "weeks":
        return bool(re.match(r"^\s*weeks?\b", after, re.I))
    if kind == "month":
        return bool(re.search(rf"\b({MONTHS})\s*$", before, re.I))
    return False


def model_fits(owner, sentence, facts):
    """Keep the selected model's numbers and the calendar model's numbers apart.

    Calendar forecast values must sit in a sentence that names the calendar model; no number
    may sit in a sentence that names only the other model.
    """
    selected = str(facts.get("model") or "")
    if not owner or selected == "calendar_ridge":
        return True
    lower = sentence.lower()
    plain = str(facts.get("model_name") or plain_name(selected)).lower()
    names_selected = bool(selected) and (plain in lower or selected.lower() in lower
                                         or selected.replace("_", " ").lower() in lower)
    names_calendar = bool(re.search(r"calendar[ _](model|ridge|pattern)", lower))
    if owner == "calendar_named":
        return names_calendar
    if owner == "calendar":
        return not (names_selected and not names_calendar)
    return not (names_calendar and not names_selected)


STOCK_BLAME = re.compile(
    r"\bstock\b[^.;]*\b(added|adds|adding|explain\w*|account\w*|contribut\w*|responsible|drove|behind)\b"
    r"|\b(explained|accounted|caused)\s+by\s+(the\s+)?(wholesaler\s+)?stock", re.I)
METHOD_PERIOD = re.compile(r"\b\d+-(month|week)\b", re.I)


def check_text(text, facts):
    context = "month_context" in facts
    sentences = re.split(r"(?<=[.!?])\s+", text.strip())
    if (not text.strip()
            or re.search(r"caused|causes|driven by|because|due to|proves|guarantee", text, re.I)
            or (context and (STOCK_BLAME.search(text) or re.search(r"unexplained", text, re.I)))
            or "\u2014" in text or has_internal_id(text)
            or not 1 <= len(sentences) <= (7 if context else 5)
            or len(text.split()) > (160 if context else 110)):
        return "rejected_wording"
    if "price" not in facts and CURRENCY.search(text):
        return "rejected_types"
    typed = [(Decimal(str(leaf(facts, path))).copy_abs(), kind, owner_of(path))
             for path, kind in number_types(facts).items()]
    for sentence in sentences:
        # "3-month average" or "12-week average" names a method; it is not a figure from the facts.
        scanned = METHOD_PERIOD.sub(r"N-\1", sentence)
        for match in re.finditer(r"\d[\d,]*(?:\.\d+)?", scanned):
            token = match.group().replace(",", "")
            decimals = len(token.split(".")[1]) if "." in token else 0
            quantum = Decimal(1).scaleb(-decimals)
            candidates = [(kind, owner) for number, kind, owner in typed
                          if number.quantize(quantum, rounding=ROUND_HALF_UP) == Decimal(token)]
            if not candidates:
                return "rejected_numbers"
            before, after = scanned[:match.start()], scanned[match.end():]
            if not any(wording_fits(kind, before, after, sentence) and model_fits(owner, sentence, facts)
                       for kind, owner in candidates):
                return "rejected_types"
    return "ok"


def rounded(value, decimals=0):
    return Decimal(str(value)).quantize(Decimal(1).scaleb(-decimals), rounding=ROUND_HALF_UP)


def side_by_side(difference):
    value = rounded(difference)
    return f"{abs(value):,.0f} units {'above' if value >= 0 else 'below'}"


def template_text(facts):
    sentences = []
    selected = facts["model"]
    label = facts.get("model_name") or plain_name(selected)
    chosen = facts.get("selected_forecast")
    month = facts.get("month_label")
    if chosen and month:
        sentences.append(f"{month}: the {label} puts {facts['product']} at "
                         f"{rounded(chosen['units']):,.0f} units.")
    if "forecast" in facts:
        forecast = facts["forecast"]
        if chosen or selected != "calendar_ridge":
            sentences.append(f"The calendar pattern puts it at {rounded(forecast['adjusted']):,.0f} units, "
                             f"{rounded(forecast['unadjusted']):,.0f} units without calendar events.")
        else:
            sentences.append(
                f"{month}: the {label} puts {facts['product']} at "
                f"{rounded(forecast['adjusted']):,.0f} units.")
            sentences.append(f"Without calendar events it would be {rounded(forecast['unadjusted']):,.0f}.")
        clauses = []
        for family, value in forecast["families"].items():
            value = rounded(value)
            if value == 0:
                continue
            name = factor_name(family)
            verb = "are" if name.endswith("s") else "is"
            clauses.append(f"{name.capitalize() if not clauses else name} {verb} associated with {value:+,.0f} units")
        if clauses:
            sentences.append(", ".join(clauses) + ".")
    accuracy = facts["accuracy"]
    sentences.append(
        f"On months it never saw, the {label} had an error of "
        f"{rounded(accuracy['model_error_percent'], 1):.1f}% "
        f"against {rounded(accuracy['flat_error_percent'], 1):.1f}% for an equal monthly split "
        f"over {accuracy['points']} test periods.")
    if accuracy["outcome"] in {"tie", "worse"}:
        sentences.append("An equal monthly split is not beaten on these test periods.")
    context = facts.get("month_context")
    if context:
        sentences.append(f"In {context['month_label']} orders were {rounded(context['actual_orders']):,.0f} "
                         f"units against a 3-month average forecast of {rounded(context['forecast']):,.0f} units.")
        if context.get("channel_data"):
            side = (f"Orders were {side_by_side(context['orders_vs_forecast'])} that average, "
                    f"pharmacy sales were {side_by_side(context['pharmacy_sales_vs_forecast'])} it")
            if context.get("doh_before") is not None and context.get("doh_after") is not None:
                side += (f", and wholesaler cover went from {rounded(context['doh_before'], 1):.1f} "
                         f"to {rounded(context['doh_after'], 1):.1f} days")
            sentences.append(side + ".")
        else:
            sentences.append(f"Orders were {side_by_side(context['orders_vs_forecast'])} that average. "
                             "No wholesaler stock data for this brand.")
    return " ".join(sentences)


def call_provider(provider, messages):
    # Discard provider exceptions and payload details: they may contain credentials.
    try:
        url, headers, body = build_request(provider, messages)
        response = httpx.post(url, headers=headers, json=body, timeout=httpx.Timeout(8.0))
        if response.status_code != 200:
            raise ValueError("Provider failed")
        payload = response.json()
        if provider == "gemini":
            text = "".join(part.get("text", "") for part in payload["candidates"][0]["content"]["parts"])
        else:
            text = payload["choices"][0]["message"]["content"]
        text = text.strip()
        if not text:
            raise ValueError("Provider failed")
        return text
    except Exception:
        raise ValueError("Provider failed") from None


def generate(facts, call=None):
    started = time.monotonic()
    ensure_env()
    call = call or call_provider
    messages = [{"role": "system", "content": SYSTEM_MESSAGE},
                {"role": "user", "content": json.dumps(facts)}]
    attempts = []
    for provider in PROVIDERS:
        if time.monotonic() - started >= 20:
            break
        if not configured(provider):
            attempts.append({"provider": provider, "outcome": "skipped_not_configured"})
            continue
        try:
            text = call(provider, messages).strip()
            if not text:
                raise ValueError("Provider failed")
            outcome = check_text(text, facts)
        except Exception:
            outcome = "error"
        attempts.append({"provider": provider, "outcome": "accepted" if outcome == "ok" else outcome})
        if outcome == "ok":
            return {"text": text, "source": provider, "model": provider_model(provider),
                    "attempts": attempts}
    return {"text": template_text(facts), "source": "template", "model": None, "attempts": attempts}


def build_facts(outputs, product, month=None, annual_total=100000000, month_context=None):
    """Facts for one product and month, keeping the selected model and the calendar model apart."""
    headline = outputs.headline(product)["products"][0]
    frequency = outputs.data.frequency
    facts = {
        "product": product,
        "model": headline["model"],
        "model_name": plain_name(headline["model"], frequency),
        "accuracy": {key: headline[key] for key in
                     ("model_error_percent", "flat_error_percent", "outcome", "points")},
    }
    date = None
    try:
        rows = outputs.adjustments(month, product)["rows"]
        if rows:
            row = rows[0]
            facts["forecast"] = {"model": "calendar_ridge", "model_name": plain_name("calendar_ridge"),
                                 **{key: row[key] for key in ("adjusted", "unadjusted", "net_events", "families")},
                                 "family_names": {family: factor_name(family) for family in row["families"]}}
            date = row["date"]
    except OutputUnavailable:
        pass
    try:
        months = outputs.phasing(annual_total, product=product)["products"][0]["months"]
        if date:
            selected = next((row for row in months if row["date"] == date), None)
        elif month is None:
            selected = months[0] if months else None
        else:
            selected = next((row for row in months if datetime.fromisoformat(row["date"]).month == month), None)
        if selected:
            facts["share_percent"] = selected["percent"]
            if selected.get("forecast") is not None:
                facts["selected_forecast"] = {"model": headline["model"], "units": selected["forecast"]}
            date = date or selected["date"]
    except OutputUnavailable:
        pass
    if date:
        parsed = datetime.fromisoformat(date)
        facts["year"] = parsed.year
        facts["month_label"] = parsed.strftime("%B %Y")
    if month_context:
        keys = ["month", "forecast_method", "forecast", "actual_orders", "pharmacy_sales",
                "doh_before", "doh_after", "channel_data"]
        context = {key: month_context.get(key) for key in keys}
        # Orders, pharmacy sales and cover are stated side by side. The stock change is left out so
        # no text can present it as a share of the miss.
        context["orders_vs_forecast"] = round(month_context["actual_orders"] - month_context["forecast"], 1)
        context["pharmacy_sales_vs_forecast"] = (round(month_context["pharmacy_sales"] - month_context["forecast"], 1)
                                                 if month_context.get("channel_data") else None)
        context["stock_explains_miss"] = False
        context["context_sentence"] = month_context.get("context_sentence")
        parsed_context = datetime.strptime(month_context["month"], "%Y-%m")
        context["month_label"] = parsed_context.strftime("%B %Y")
        context["year"] = parsed_context.year
        context["by_customer"] = month_context.get("by_customer", [])[:3]
        facts["month_context"] = context
    facts["number_types"] = number_types(facts)
    return facts

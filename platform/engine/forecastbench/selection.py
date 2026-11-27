"""method_selection.json: the methods the method tests chose, and what the engine then serves.

  {"products": {"BRAND": {"split_method": {...}, "order_method": {...}}},
   "default": {"split_method": {...}, "order_method": {...}},
   "weekly": {"products": {...}, "default": {...}}}

`split_method` decides how an annual total is divided into months; `order_method` decides how many
units to expect. A brand's own entry wins over `default`, key by key; weekly runs read only the
`weekly` section. A method entry is {"id", "name", "sentence", "error", "baseline_error", "baseline",
"evidence"}; only `id` is required. Ids are checked when the file is read.
"""
import json
from pathlib import Path

from .models import canonical_id, known
from .names import describe

KINDS = ("split_method", "order_method")
ENTRY_KEYS = {"id", "name", "sentence", "error", "baseline_error", "baseline", "evidence"}
SECTION_KEYS = {"products", "default"}
SUPPORTED = ("equal_split, last_year_shape, mean_k (mean_4), lwma_k (lwma_6), naive, seasonal_naive, ses, holt, "
             "damped, theta, ets, arima, comb, median(a,b,...), mean(a,b,...), or any model name in the registry")


class MethodSelectionError(ValueError):
    pass


def empty():
    return {"products": {}, "default": {}, "weekly": {"products": {}, "default": {}}}


def at(*parts):
    return ".".join(part for part in parts if part)


def entry(raw, where, frequency, file):
    if raw is None:
        return None
    if not isinstance(raw, dict) or not isinstance(raw.get("id"), str) or not raw["id"].strip():
        raise MethodSelectionError(f"{file}: {where} needs an object with a text \"id\"")
    unknown = set(raw) - ENTRY_KEYS
    if unknown:
        raise MethodSelectionError(f"{file}: {where} has unknown keys {sorted(unknown)}; use {sorted(ENTRY_KEYS)}")
    identifier = canonical_id(raw["id"])
    if not known(identifier):
        raise MethodSelectionError(f"{file}: unknown method id {raw['id']!r} in {where}. Supported: {SUPPORTED}")
    for key in ["error", "baseline_error"]:
        value = raw.get(key)
        if value is not None and (isinstance(value, bool) or not isinstance(value, (int, float))):
            raise MethodSelectionError(f"{file}: {where}.{key} must be a number or null, got {value!r}")
    name, sentence = describe(identifier, frequency)
    result = {key: raw.get(key) for key in ["id", "name", "sentence", "error", "baseline_error", "baseline",
                                            "evidence"] if key in raw}
    return {**result, "id": identifier, "name": raw.get("name") or name, "sentence": raw.get("sentence") or sentence}


def section(raw, where, frequency, file):
    if not isinstance(raw, dict) or set(raw) - SECTION_KEYS:
        extra = sorted(set(raw) - SECTION_KEYS) if isinstance(raw, dict) else raw
        raise MethodSelectionError(f"{file}: {where} may only hold \"products\" and \"default\", got {extra}")

    def methods(value, label):
        if not isinstance(value, dict) or set(value) - set(KINDS):
            unknown = sorted(set(value) - set(KINDS)) if isinstance(value, dict) else value
            raise MethodSelectionError(f"{file}: {label} may only hold {list(KINDS)}, got {unknown}")
        return {kind: entry(value[kind], at(label, kind), frequency, file) for kind in value}
    products = raw.get("products", {})
    if not isinstance(products, dict):
        raise MethodSelectionError(f"{file}: {where}.products must be an object of brands")
    return {"products": {brand: methods(value, at(where, "products", brand)) for brand, value in products.items()},
            "default": methods(raw.get("default", {}), at(where, "default"))}


_CACHE = {}


def load(path):
    """Parse and check the file. A missing file is an empty selection; a bad one raises MethodSelectionError."""
    path = Path(path)
    try:
        stat = path.stat()
    except FileNotFoundError:
        return empty()
    key = (str(path), stat.st_mtime_ns, stat.st_size)
    if key not in _CACHE:
        _CACHE.clear()
        _CACHE[key] = parse(path)
    return _CACHE[key]


def parse(path):
    text = path.read_text(encoding="utf-8")
    try:
        raw = json.loads(text)
    except json.JSONDecodeError as exc:
        raise MethodSelectionError(f"{path.name} is not valid JSON: {exc}") from None
    file = path.name
    if not isinstance(raw, dict):
        raise MethodSelectionError(f"{file}: the top level must be an object")
    unknown = {key for key in raw if key not in SECTION_KEYS | {"weekly"} and not key.startswith("_")}
    if unknown:
        raise MethodSelectionError(f"{file}: unknown top-level keys {sorted(unknown)}; use products, default, weekly")
    monthly = section({k: raw[k] for k in SECTION_KEYS if k in raw}, "", "monthly", file)
    weekly = section(raw.get("weekly", {}), "weekly", "weekly", file)
    return {**monthly, "weekly": weekly}


def method_for(selection, product, kind, frequency):
    """The method entry for a brand: its own entry if it has that key, else the section default."""
    part = selection["weekly"] if frequency == "weekly" else selection
    own = part["products"].get(product)
    if own is not None and kind in own:
        return own[kind]
    return part["default"].get(kind)


def methods_for(selection, product, frequency):
    return {kind: method_for(selection, product, kind, frequency) for kind in KINDS}


def model_ids(selection, products, frequency):
    """Every method id a run for these brands must compute, in file order without repeats."""
    ids = []
    for product in products:
        for kind in KINDS:
            chosen = method_for(selection, product, kind, frequency)
            if chosen is not None and chosen["id"] not in ids:
                ids.append(chosen["id"])
    return ids

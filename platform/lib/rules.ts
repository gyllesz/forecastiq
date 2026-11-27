// Small rules shared by the screens: input checks, plain wording for engine text and the
// change-log labels. Pure, so each one is unit tested.
import type { Change } from "./contract";

export const NO_FORECAST = "Not enough recent orders to forecast this brand.";
export const NO_STOCK = "No wholesaler stock data for this brand.";

function toNumber(text: string) {
  const clean = text.replace(/a\$/i, "").replace(/[,\s]/g, "");
  if (!/^\d+(\.\d+)?$/.test(clean)) return null;
  const value = Number(clean);
  return Number.isFinite(value) ? value : null;
}

/** A price, a plan or a threshold: a number above zero, otherwise null. */
export function parseAmount(text: string) {
  const value = toNumber(text);
  return value !== null && value > 0 ? value : null;
}
/** An override share: 0 to 100. */
export function parseShare(text: string) {
  const value = toNumber(text);
  return value !== null && value <= 100 ? value : null;
}
/** Override units: zero or more. */
export function parseUnits(text: string) {
  return toNumber(text);
}

const MODEL_WORDS =
  /\b(rolling[_ ]mean|flow[_ ]damped|flat[_ ]split|calendar[_ ]ridge|seasonal[_ ]naive|sf[_ ]autoets|sf[_ ]mstl|purchase[_ ]cycle|autoets|mstl|lightgbm|mean3)\b/i;
const FACTOR_IDS = /\b(public_holidays|pbs_price_changes|year_end)\b/;
const RUN_ID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i;
const FILE_NAME = /\.(xlsx|xls|csv|json)\b/i;
const ENGINE_SPEAK = /\binspect skips\b|\bbody\.|\bskips\b/i;

/** True when the text carries a model id, factor id, run id or file name Alex should not see. */
export function isInternalText(text: string) {
  return [MODEL_WORDS, FACTOR_IDS, RUN_ID, FILE_NAME, ENGINE_SPEAK].some((re) => re.test(text));
}

/** Engine wording safe to show: abbreviations spelled out. */
export function plainEngineText(text: string) {
  return text.replace(/\bEOFY\b/g, "end of financial year");
}

/** The engine's own detail when it reads as plain English, otherwise our sentence. */
export function plainDetail(detail: string | undefined, fallback: string) {
  const text = detail?.trim();
  return text && !isInternalText(text) ? plainEngineText(text) : fallback;
}

/** "Wholesaler sales Jul 2024 to Jun 2025.xlsx" becomes words, never a file name. */
export function sourcesText(files: string[]) {
  const kinds = [
    [/purchases/i, "orders"],
    [/sales/i, "sales"],
    [/soh|stock/i, "stock"],
  ] as const;
  const found = kinds.filter(([re]) => files.some((f) => re.test(f))).map(([, word]) => word);
  if (!found.length) return "";
  const list = found.length === 1 ? found[0] : `${found.slice(0, -1).join(", ")} and ${found.at(-1)}`;
  return `wholesaler ${list} files`;
}

const REASON: Record<Change["reason"], string> = {
  new_actuals: "New actuals",
  assumption_change: "Assumption change",
  override: "Override kept",
  method_change: "Method change",
};
/** Months that only moved because an override rescaled the rest are not assumption changes. */
export function changeLabel(change: Change, productHasOverride: boolean) {
  if (change.reason === "assumption_change" && productHasOverride) return "Rescaled after override";
  return REASON[change.reason] ?? change.reason;
}

/**
 * Why an engine rewrite must not replace the draft, or null when it is fine to use: internal
 * names (models, factor ids, run ids) or a price Alex never entered.
 */
export function rewriteProblem(text: string, price: number | null) {
  if (!text.trim()) return "The rewrite came back empty.";
  if (isInternalText(text)) return "The rewrite used internal names.";
  if (price === null && /A\$\s?\d/.test(text)) return "The rewrite used a price that was not entered.";
  return null;
}

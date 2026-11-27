// The four-step flow (Upload, Snapshot, Plan, Report): plain-English facts for a finance analyst.
// Pure, so every sentence and rule is unit tested. Facts come from the engine's miss answers
// (actuals); plan numbers come from the served split and the served model's forecast rows.
import type { Change, ForecastRow, Miss, PhasingProduct } from "./contract";
import { brandName } from "./names";
import { changeLabel } from "./rules";
import type { Res } from "./engine";
import { addMonths, MINUS, MONTH_NAMES, monthIndex, monthLabel, number, signed } from "./format";
import type { Part, SplitRow } from "./monthly";

export const RULES = {
  /** A refill is likely when stock days fall below this share of usual. */
  expectShare: 0.5,
};
/** A change against usual smaller than this, in percent, counts as holding. */
export const HOLD = 10;
/** A brand is flagged when its orders and pharmacy sales differ by more than this, in percent. */
export const FLAG = 15;

export interface BrandFacts {
  product: string;
  month: string;
  orders: number;
  /** The 3-month average of orders before the month (the engine's miss forecast). */
  usualOrders: number | null;
  pharmacy: number | null;
  usualPharmacy: number | null;
  /** Wholesaler stock, days on hand at the end of the month. */
  doh: number | null;
  dohBefore: number | null;
  usualDoh: number | null;
}

const monthName = (month: string) => MONTH_NAMES[monthIndex(month)];

function average(values: (number | null | undefined)[]) {
  if (values.some((v) => v === null || v === undefined || !Number.isFinite(v))) return null;
  return (values as number[]).reduce((n, v) => n + v, 0) / values.length;
}

/** Facts for one brand and month, with "usual" as the average of the three months before. */
export function brandFacts(product: string, month: string, misses: Record<string, Res<Miss> | undefined>): BrandFacts | null {
  const res = misses[month];
  if (res?.state !== "ok") return null;
  const m = res.data;
  const prior = [3, 2, 1].map((k) => {
    const r = misses[addMonths(month, -k)];
    return r?.state === "ok" ? r.data : null;
  });
  return {
    product,
    month,
    orders: m.actual_orders,
    usualOrders: m.forecast > 0 ? m.forecast : null,
    pharmacy: m.pharmacy_sales,
    usualPharmacy: average(prior.map((p) => p?.pharmacy_sales)),
    doh: m.doh_after,
    dohBefore: m.doh_before,
    usualDoh: average(prior.map((p) => p?.doh_after)),
  };
}

/**
 * Facts from orders alone (uploaded files the engine has no monthly breakdown for): the month's
 * orders against the average of the three months before.
 */
export function factsFromActuals(product: string, month: string, actuals: Record<string, number>): BrandFacts | null {
  const orders = actuals[month];
  if (orders === undefined) return null;
  const usual = average([3, 2, 1].map((k) => actuals[addMonths(month, -k)]));
  return {
    product,
    month,
    orders,
    usualOrders: usual !== null && usual > 0 ? usual : null,
    pharmacy: null,
    usualPharmacy: null,
    doh: null,
    dohBefore: null,
    usualDoh: null,
  };
}

/** Percent above (positive) or below (negative) usual; null when usual is unknown or zero. */
export function vsUsual(value: number | null, usual: number | null) {
  if (value === null || usual === null || usual <= 0) return null;
  return (value / usual - 1) * 100;
}

const percent = (v: number) => `${Math.round(Math.abs(v))}%`;
const join = (parts: Part[]) => parts.map((p) => ("t" in p ? p.t : p.n)).join("");
const done = (parts: Part[]) => ({ parts, text: join(parts) });

function stockMove(f: BrandFacts): "down" | "up" | null {
  if (f.doh === null || f.dohBefore === null || f.doh === f.dohBefore) return null;
  return f.doh < f.dohBefore ? "down" : "up";
}

/**
 * The month in one sentence, numbers included: orders against usual (the 3-month average before),
 * what pharmacies sold, the wholesalers' stock against usual, and what that says about demand. The
 * verdict follows the same rule as the "All brands" panel, so the two always agree.
 * The Report opens with the same sentence.
 */
export function snapshotSentence(f: BrandFacts): { text: string; parts: Part[] } {
  const M = monthName(f.month);
  const o = vsUsual(f.orders, f.usualOrders);
  const orders = number(f.orders);
  const move: Part[] =
    o === null
      ? [{ t: "were " }, { n: orders, tone: "orders" }, { t: " units" }]
      : Math.abs(o) <= HOLD
        ? [{ t: "held at " }, { n: orders, tone: "orders" }, { t: " units" }]
        : [{ t: `${o < 0 ? "fell" : "rose"} ` }, { n: percent(o) }, { t: " to " }, { n: orders, tone: "orders" }, { t: " units" }];
  const lead: Part[] = [{ t: `${M} orders ` }, ...move];
  if (f.pharmacy === null || f.pharmacy <= 0) return done([...lead, { t: ". No pharmacy sales data to check demand." }]);
  const sales = number(f.pharmacy);
  const p = vsUsual(f.pharmacy, f.usualPharmacy ?? f.usualOrders) ?? 0;
  const g = gapOf(f);
  const stock = stockMove(f);
  const stockPart = (dir: "down" | "up"): Part[] =>
    stock === dir && f.doh !== null
      ? [
          { t: dir === "down" ? " Wholesalers ran stock down to " : " Wholesalers built stock up to " },
          { n: f.doh.toFixed(1), tone: "stock" },
          { t: " days" },
          ...(f.usualDoh !== null ? [{ t: ", against a usual " }, { n: f.usualDoh.toFixed(1) }, { t: " days" }] : []),
          { t: "." },
        ]
      : [];
  if (g < -FLAG) {
    if (p < -HOLD)
      return done([...lead, { t: ", and pharmacy sales fell " }, { n: percent(p) }, { t: " to " }, { n: sales, tone: "pharmacy" }, { t: " units." }, ...stockPart("down"), { t: " Demand dropped too." }]);
    const but = o !== null && o > HOLD ? ", but pharmacies sold even more, " : ", but pharmacies still sold ";
    return done([...lead, { t: but }, { n: sales, tone: "pharmacy" }, { t: " units." }, ...stockPart("down"), { t: " Demand did not drop." }]);
  }
  if (g > FLAG)
    return done([...lead, { t: ", more than pharmacies sold (" }, { n: sales, tone: "pharmacy" }, { t: " units)." }, ...stockPart("up"), { t: " Orders ran ahead of demand." }]);
  const demand = p > HOLD ? "Demand rose." : p < -HOLD ? "Demand fell." : "Demand was steady.";
  return done([...lead, { t: ", in line with pharmacy sales of " }, { n: sales, tone: "pharmacy" }, { t: ` units. ${demand}` }]);
}

export interface DemandItem {
  kind: "stocking" | "using" | "real" | "unknown";
  products: string[];
  /** Each brand with what is new about it, e.g. { product: "BRAND-C", detail: ", orders 60% over pharmacy sales" }. */
  entries: { product: string; detail: string }[];
  /** Between entries: "; " when each has a detail, ", " for a plain list. */
  separator: string;
  /** After the list, e.g. ", no pharmacy sales data". */
  tail: string;
  /** The whole row as one line of text. */
  text: string;
}

/** True when stock days are under half of usual: a refill order is likely next month. */
export function expectsRefill(f: BrandFacts) {
  return f.doh !== null && f.usualDoh !== null && f.usualDoh > 0 && f.doh < f.usualDoh * RULES.expectShare;
}

/** Orders against pharmacy sales the same month, in percent; 0 when there is no pharmacy figure. */
function gapOf(f: BrandFacts) {
  return f.pharmacy !== null && f.pharmacy > 0 ? (f.orders / f.pharmacy - 1) * 100 : 0;
}

/**
 * All brands in the month: each brand's orders against what pharmacies sold the same month.
 * More than FLAG% above is stocking up, more than FLAG% below is using stock, otherwise real
 * demand. One row per verdict, the current brand first, then the biggest. The current brand's own
 * numbers are already in the headline, so its entry only adds what is new (an expected refill order).
 */
export function demandCheck(facts: BrandFacts[], current?: string): DemandItem[] {
  // The current brand first in its row, then the biggest brands.
  const bySize = [...facts].filter((f) => f.orders > 0).sort((a, b) => Number(b.product === current) - Number(a.product === current) || b.orders - a.orders);
  const known = bySize.filter((f) => f.pharmacy !== null && f.pharmacy > 0);
  const refill = (f: BrandFacts) => `refill order likely in ${monthName(addMonths(f.month, 1))}`;
  const detail = (f: BrandFacts) => {
    const g = gapOf(f);
    if (f.product === current && g < 0 && expectsRefill(f)) return `, ${refill(f)}`;
    const gap = `orders ${percent(g)} ${g > 0 ? "over" : "under"} pharmacy sales`;
    return `, ${gap}${g < 0 && expectsRefill(f) ? `, ${refill(f)}` : ""}`;
  };
  const name = (f: BrandFacts) => (f.product === current ? `${f.product} (this brand)` : f.product);
  const row = (kind: DemandItem["kind"], list: BrandFacts[], withDetail: boolean, tail = ""): DemandItem[] => {
    if (!list.length) return [];
    const entries = list.map((f) => ({ product: f.product, detail: withDetail ? detail(f) : "" }));
    const separator = withDetail ? "; " : ", ";
    const text = list.map((f, i) => name(f) + entries[i].detail).join(separator) + tail;
    return [{ kind, products: list.map((f) => f.product), entries, separator, tail, text }];
  };
  return [
    ...row("using", known.filter((f) => gapOf(f) < -FLAG), true),
    ...row("stocking", known.filter((f) => gapOf(f) > FLAG), true),
    ...row("real", known.filter((f) => Math.abs(gapOf(f)) <= FLAG), false),
    ...row("unknown", bySize.filter((f) => f.pharmacy === null || f.pharmacy <= 0), false, ", no pharmacy sales data"),
  ];
}

/**
 * The approved summary template: the brand, its orders against the three months before, what
 * pharmacies sold, the wholesalers' stock and the refill it points to. The 12-month figure sits in
 * the Report headline; factor sentences follow from factorSummary.
 */
export function reportSummary(input: { facts: BrandFacts; expectRefill: boolean }) {
  const f = input.facts;
  const o = vsUsual(f.orders, f.usualOrders);
  const span = `the ${monthName(addMonths(f.month, -3))} to ${monthName(addMonths(f.month, -1))} average`;
  const vs = o === null ? "" : Math.abs(o) <= HOLD ? `, close to ${span}` : `, ${percent(o)} ${o < 0 ? "below" : "above"} ${span}`;
  const sold = f.pharmacy !== null && f.pharmacy > 0 ? `, while pharmacies sold ${number(f.pharmacy)} units` : "";
  const out = [`${brandName(f.product)}: ${monthName(f.month)} orders were ${number(f.orders)} units${vs}${sold}.`];
  const stock = stockMove(f);
  if (stock && f.doh !== null) {
    const usual = f.usualDoh !== null ? ` against a usual ${f.usualDoh.toFixed(1)} days` : "";
    const refill = stock === "down" && input.expectRefill ? `, so a refill order is likely in ${monthName(addMonths(f.month, 1))}` : "";
    out.push(`Wholesalers ${stock === "down" ? "ran their stock down" : "built their stock up"} to ${f.doh.toFixed(1)} days${usual}${refill}.`);
  } else if (input.expectRefill) out.push(`A refill order is likely in ${monthName(addMonths(f.month, 1))}.`);
  return out.join(" ");
}

/** Report headline: the 12 months in units, and in A$ once every product has a price (A 47). */
export function reportHeadline(units: number, revenue: number | null) {
  return `Next 12 months: ${number(units)} units${revenue === null ? "" : `, A$${number(revenue)}`}.`;
}

/** The note under the Report headline: the price basis and each factor's effect on the total. */
export function reportHeadlineNote(priced: boolean, effects: { name: string; units: number }[]) {
  const shown = effects.filter((e) => Math.round(e.units) !== 0);
  return {
    price: priced ? "At the entered product prices." : "",
    factors: shown.length ? `Includes ${shown.map((e) => `${lowerFirst(e.name)}, ${signed(e.units)} units`).join("; ")}.` : "",
  };
}

/** "End of financial year" reads "end of financial year" mid-sentence; "EOFY" stays as it is. */
const PROPER = /^(January|February|March|April|May|June|July|August|September|October|November|December|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Christmas|Easter|Anzac|Boxing|Australia|New Year)\b/;
export const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) && !PROPER.test(s) ? s[0].toLowerCase() + s.slice(1) : s);

/** Change of the expected year on last year: "−5.2%", one decimal, a minus sign. */
export function financeChange(expected: number | null, lastYear: number | null) {
  if (expected === null || !lastYear) return "n/a";
  const v = (expected / lastYear - 1) * 100;
  const r = Math.round(v * 10) / 10 || 0;
  return `${r > 0 ? "+" : r < 0 ? MINUS : ""}${Math.abs(r).toFixed(1)}%`;
}

/** Beside the Units field on the sheet: "7.8% of the year". */
export function shareOfYear(units: number | null, total: number) {
  if (units === null || !(total > 0)) return "";
  return `${((units / total) * 100).toFixed(1)}% of the year`;
}

/** One line of a month's history: "After Jun 2025 actuals: 7.4% → 7.8% of the year". */
export function historyLine(c: Change, asOf: string, productHasOverride: boolean) {
  const label = c.reason === "new_actuals" ? `After ${monthLabel(asOf)} actuals` : changeLabel(c, productHasOverride);
  return {
    label,
    before: c.before_share === null ? "n/a" : `${c.before_share.toFixed(1)}%`,
    now: c.now_is_actual ? `actual ${number(c.now_units)} units` : c.now_share === null ? "n/a" : `${c.now_share.toFixed(1)}%`,
  };
}

/** "Running stock down" is one state with one name on every step (A 21). */
export const VERDICT_LABEL: Record<DemandItem["kind"], string> = { using: "Running stock down", stocking: "Stocking up", real: "Real demand", unknown: "Can't tell" };

/**
 * "How was this worked out?": how far off the forecast ran in past tests and how it works, in
 * plain words. No method name and no "backtests" (A 24).
 */
export function howWorkedOut(phasing: PhasingProduct, tested: string, guardTripped = false) {
  const order = phasing.recommended_method?.status === "tested" ? phasing.recommended_method.order_method : null;
  const served = !guardTripped && order && order.id === phasing.model ? order : null;
  const fallback = "The forecast is the average of the last 3 months of orders.";
  if (!served) return { accuracy: null, how: phasing.model === "rolling_mean" || guardTripped ? fallback : "The tested method was not applied to this brand." };
  const accuracy =
    served.error !== null && served.baseline_error !== null
      ? {
          before: `In past tests${tested ? ` (${tested})` : ""} this forecast was off by `,
          figure: `${served.error.toFixed(1)}%`,
          after: ` on average, against ${served.baseline_error.toFixed(1)}% for a ${/average/.test(served.baseline) && !/^simple /.test(served.baseline) ? `simple ${served.baseline}` : served.baseline}.`,
        }
      : null;
  return { accuracy, how: "It follows the long-run direction of orders and repeats each year's seasonal pattern." };
}

/** Round to what a person would say: hundreds above 1,000, tens above 100. */
export function niceRound(v: number) {
  const step = Math.abs(v) >= 1000 ? 100 : Math.abs(v) >= 100 ? 10 : 1;
  return Math.round(v / step) * step;
}

export interface PlanRow {
  month: string;
  units: number;
  share: number;
  low: number | null;
  high: number | null;
  revenue: number | null;
  overridden: boolean;
}

/**
 * Units from the served split. The 80% range is the served model's own range for the month, as a
 * share of its forecast, applied to the month's units: the split can move units between months, so
 * the range follows the units it describes. Every month gets one.
 */
export function planRows(input: { rows: SplitRow[]; forecast: ForecastRow[]; model: string; product: string; price: number | null }): PlanRow[] {
  const bands = new Map(
    input.forecast.filter((r) => r.product === input.product && r.model === input.model).map((r) => [r.date.slice(0, 7), r]),
  );
  return input.rows.map((r) => {
    const b = bands.get(r.month);
    const scale = (v: number | null | undefined) => (b && v !== null && v !== undefined && b.predicted > 0 ? (v / b.predicted) * r.units : null);
    return {
      month: r.month,
      units: r.units,
      share: r.active,
      low: scale(b?.lower),
      high: scale(b?.upper),
      revenue: input.price === null ? null : r.units * input.price,
      overridden: !!r.overridden,
    };
  });
}

/** The one table behind the screen and Copy for Excel. */
export function planTable(rows: PlanRow[], price: number | null) {
  const head = ["Month", "Units", "Low (80%)", "High (80%)", ...(price !== null ? ["Revenue A$"] : [])];
  const cell = (v: number | null) => (v === null ? "" : Math.round(v));
  const body: (string | number)[][] = rows.map((r) => [r.month, Math.round(r.units), cell(r.low), cell(r.high), ...(price !== null ? [cell(r.revenue)] : [])]);
  const units = rows.reduce((n, r) => n + r.units, 0);
  body.push(["Year", Math.round(units), "", "", ...(price !== null ? [Math.round(units * price)] : [])]);
  return { head, body };
}

export function toTsv(table: { head: string[]; body: (string | number)[][] }) {
  return [table.head, ...table.body].map((r) => r.join("\t")).join("\n");
}

export function toCsv(table: { head: string[]; body: (string | number)[][] }) {
  const esc = (v: string | number) => (typeof v === "string" && /[",\n]/.test(v) ? `"${v.replaceAll('"', '""')}"` : String(v));
  return [table.head, ...table.body].map((r) => r.map(esc).join(",")).join("\n");
}

/** If last year's stocking repeats: the month that rises most and the one that drops most. */
export function restockSentence(rows: SplitRow[]) {
  const known = rows.filter((r) => r.repeats !== null);
  if (known.length < 2) return null;
  const values = known.map((r) => r.repeats!);
  const hi = known[values.indexOf(Math.max(...values))];
  const lo = known[values.indexOf(Math.min(...values))];
  return `If wholesalers stock up like last year, ${monthName(hi.month)} rises to ${hi.repeats!.toFixed(1)}% of the year and ${monthName(lo.month)} drops to ${lo.repeats!.toFixed(1)}%. The year total stays the same.`;
}

/** The first line of anything Alex copies: the brand, which months are forecast and which are actual. */
export function forecastOpening(asOf: string, brand?: string) {
  const window = `orecast from ${monthLabel(addMonths(asOf, 1))}, based on actuals to ${monthLabel(asOf)}.`;
  return brand ? `${brand} f${window}` : `F${window}`;
}

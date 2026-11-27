// Pure derivations for the five monthly steps. Every number comes from an engine response;
// values computed here (flags, deviations, units at plan, revenue) are stated on screen.
import type {
  Arrived,
  BacktestRow,
  Miss,
  Override,
  PhasingProduct,
  RecommendedMethod,
  RunStatus,
  Scenario,
} from "./contract";
import type { Res } from "./engine";
import {
  aboveBelow,
  addMonths,
  monthIndex,
  monthLong,
  monthShort,
  number,
  money,
  pct,
} from "./format";
import { NO_STOCK, plainEngineText } from "./rules";

export const EQUAL = 100 / 12;

export interface ChannelMonth {
  month: string;
  known: boolean;
  orders: number | null;
  pharmacy: number | null;
  doh: number | null;
  stock: number | null;
  isNew: boolean;
  source: "miss" | "backtest" | "none";
}

/** Twelve months of the as_of year: actuals up to as_of, unknown after. */
export function channelYear(input: {
  asOf: string;
  product: string;
  miss: Record<string, Res<Miss>>;
  backtest: BacktestRow[];
  arrivedMonths: string[];
}): ChannelMonth[] {
  const year = input.asOf.slice(0, 4);
  const actuals = new Map<string, number>();
  for (const r of input.backtest)
    if (r.product === input.product) actuals.set(r.date.slice(0, 7), r.actual);
  return Array.from({ length: 12 }, (_, i) => {
    const month = `${year}-${String(i + 1).padStart(2, "0")}`;
    const known = month <= input.asOf;
    const m = input.miss[month];
    const isNew = input.arrivedMonths.includes(month);
    if (known && m?.state === "ok")
      return {
        month,
        known,
        orders: m.data.actual_orders,
        pharmacy: m.data.pharmacy_sales,
        doh: m.data.doh_after,
        stock: m.data.stock_after,
        isNew,
        source: "miss",
      };
    const backtest = known ? actuals.get(month) : undefined;
    return {
      month,
      known,
      orders: backtest ?? null,
      pharmacy: null,
      doh: null,
      stock: null,
      isNew,
      source: backtest === undefined ? "none" : "backtest",
    };
  });
}

/** Usual stock cover: the median days on hand of the known months shown. */
export function usualDoh(months: ChannelMonth[]) {
  const values = months
    .map((m) => m.doh)
    .filter((v): v is number => v !== null)
    .sort((a, b) => a - b);
  if (!values.length) return null;
  const mid = Math.floor(values.length / 2);
  return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
}

export interface Flag {
  month: string;
  gap: number;
  kind: "run_down" | "refill";
}
export function stockingFlags(months: ChannelMonth[], threshold: number) {
  return months.flatMap((m): Flag[] => {
    if (m.orders === null || m.pharmacy === null || m.pharmacy <= 0) return [];
    const gap = (m.orders / m.pharmacy - 1) * 100;
    if (Math.abs(gap) <= threshold) return [];
    return [{ month: m.month, gap, kind: gap < 0 ? "run_down" : "refill" }];
  });
}

export function arrivedSentence(
  month: string,
  miss: Res<Miss> | undefined,
  channel: ChannelMonth | undefined,
  /** True only after a refresh brought this month in. Before it, the month is simply the cutoff. */
  arrived = false,
) {
  const name = monthLong(month).split(" ")[0];
  const lead = arrived ? `${name} arrived: orders ` : `Actuals to ${monthLong(month)}: orders `;
  if (miss?.state === "ok") {
    const m = miss.data;
    if (m.channel_data && m.pharmacy_sales !== null)
      return {
        text: `${lead}${number(m.actual_orders)}, pharmacy sales ${number(m.pharmacy_sales)}. The tank went from ${m.doh_before?.toFixed(1)} to ${m.doh_after?.toFixed(1)} days.`,
        parts: [
          { t: lead },
          { n: number(m.actual_orders) },
          { t: ", pharmacy sales " },
          { n: number(m.pharmacy_sales) },
          { t: ". The tank went from " },
          { n: m.doh_before?.toFixed(1) ?? "n/a" },
          { t: " to " },
          { n: m.doh_after?.toFixed(1) ?? "n/a" },
          { t: " days." },
        ],
      };
    return {
      text: `${lead}${number(m.actual_orders)}. ${NO_STOCK}`,
      parts: [{ t: lead }, { n: number(m.actual_orders) }, { t: `. ${NO_STOCK}` }],
    };
  }
  if (channel?.orders !== null && channel?.orders !== undefined)
    return {
      text: `Actuals to ${monthLong(month)}: orders ${number(channel.orders)}.`,
      parts: [
        { t: `Actuals to ${monthLong(month)}: orders ` },
        { n: number(channel.orders) },
        { t: "." },
      ],
    };
  return {
    text: `Actuals to ${monthLong(month)}.`,
    parts: [{ t: `Actuals to ${monthLong(month)}.` }],
  };
}

/** A run of text, or a figure (shown in monospace; `tone` colours it like its chart series). */
export type Part = { t: string } | { n: string; tone?: "orders" | "pharmacy" | "stock" };

/**
 * Why we missed. Stock is context, not a share of the miss: three facts side by side (orders and
 * pharmacy sales against the 3-month average, wholesaler cover before and after). The engine's
 * own `context_sentence` wins when it sends one; otherwise the same sentence is composed here.
 */
export function missSentence(m: Miss): { text: string; parts: Part[] } {
  if (m.context_sentence) return { text: m.context_sentence, parts: [{ t: m.context_sentence }] };
  const month = monthLong(m.month).split(" ")[0];
  const parts: Part[] = [
    { t: `${month} orders were ` },
    { n: aboveBelow(m.actual_orders - m.forecast) },
    { t: " the 3-month average" },
  ];
  if (m.channel_data && m.pharmacy_sales !== null && m.doh_before !== null && m.doh_after !== null)
    parts.push(
      { t: "; pharmacy sales were " },
      { n: aboveBelow(m.pharmacy_sales - m.forecast) },
      { t: " it; wholesaler cover went from " },
      { n: m.doh_before.toFixed(1) },
      { t: " to " },
      { n: m.doh_after.toFixed(1) },
      { t: " days." },
    );
  else parts.push({ t: `. ${NO_STOCK}` });
  return { text: parts.map((p) => ("t" in p ? p.t : p.n)).join(""), parts };
}

/** The engine's notes on a miss, minus the one that explains "unexplained" (no longer shown). */
export function missNotes(m: Miss) {
  return m.notes.filter((n) => !/unexplained/i.test(n)).map(plainEngineText);
}

export function flagSentence(flags: Flag[], threshold: number) {
  if (!flags.length)
    return `No month this year has orders and pharmacy sales more than ${threshold}% apart (assumed threshold).`;
  const list = flags
    .map(
      (f) =>
        `${monthShort(f.month)} ${f.kind === "run_down" ? "ran down" : "refilled"} (${f.gap > 0 ? "+" : "−"}${Math.abs(f.gap).toFixed(1)}%)`,
    )
    .join(", ");
  return `${flags.length === 1 ? "One month" : `${flags.length} months`} flagged at the assumed ${threshold}% threshold: ${list}.`;
}

export interface SplitRow {
  month: string;
  forecast: number;
  share: number;
  equal: number;
  past: number | null;
  repeats: number | null;
  hold4: number | null;
  active: number;
  units: number;
  overridden: Override | undefined;
  /** The engine's own share for this month, before Alex's override. */
  engineShare: number | null;
  /** The engine's own orders forecast for this month, before Alex's override. */
  engineForecast: number | null;
}
export type Cover = "model" | "repeat" | "hold4";

export function splitRows(input: {
  phasing: PhasingProduct;
  scenario: Scenario | null;
  cover: Cover;
  plan: number;
  overrides: Override[];
}): SplitRow[] {
  const scen = input.scenario?.products.find(
    (p) => p.product === input.phasing.product,
  );
  const rows = input.phasing.months.map((m) => {
    const month = m.date.slice(0, 7);
    const s = scen?.months.find((x) => x.date.slice(0, 7) === month);
    const repeats = s?.base_percent ?? null,
      hold4 = s?.scenario_percent ?? null;
    const active =
      input.cover === "repeat" && repeats !== null
        ? repeats
        : input.cover === "hold4" && hold4 !== null
          ? hold4
          : m.percent;
    // Engine v2 applies overrides itself (and rescales the other months); older engines do not.
    const engineApplies = m.override !== undefined;
    const override = engineApplies
      ? (m.override ?? undefined)
      : input.overrides.filter((o) => o.product === input.phasing.product && o.month === month).at(-1);
    const units =
      engineApplies || !override
        ? (active / 100) * input.plan
        : (override.units ?? (override.share != null ? (override.share / 100) * input.plan : (active / 100) * input.plan));
    return {
      month,
      forecast: m.forecast,
      share: m.percent,
      equal: m.flat_percent,
      past: m.historical_percent,
      repeats,
      hold4,
      active: engineApplies ? active : (override?.share ?? active),
      units,
      overridden: override,
      engineShare: m.engine_share ?? (override ? null : m.percent),
      engineForecast: m.engine_units ?? (override ? null : m.forecast),
    };
  });
  // A month Alex set keeps exactly his units (his share, unrounded); the others share the rest.
  const pinned = rows.map((r) =>
    r.overridden?.share != null ? (r.overridden.share / 100) * input.plan : !engineAppliesTo(input.phasing) && r.overridden?.units != null ? r.units : null,
  );
  const held = holdTotal(rows.map((r) => r.units), pinned, input.plan);
  return rows.map((r, i) => ({ ...r, units: held[i] }));
}

const engineAppliesTo = (phasing: PhasingProduct) => phasing.months.some((m) => m.override !== undefined);

/**
 * Units per month that add up to the year total exactly once Alex changes a month. Pinned months keep
 * his units; the others are scaled to the rest of the total, so a change moves units between months
 * and never changes the year, however the engine rounded its shares.
 */
export function holdTotal(units: number[], pinned: (number | null)[], total: number): number[] {
  // Nothing changed: the engine's own split, as it is.
  if (pinned.every((p) => p === null)) return units;
  const fixed = pinned.reduce<number>((n, p) => n + (p ?? 0), 0);
  const free = units.reduce((n, u, i) => (pinned[i] === null ? n + u : n), 0);
  const scale = free > 0 ? Math.max(0, total - fixed) / free : 0;
  const exact = units.map((u, i) => pinned[i] ?? u * scale);
  // Whole units, so the months on screen add up to the year: the largest-remainder method.
  const target = Math.round(total);
  const whole = exact.map((v) => Math.floor(v + 1e-9));
  let left = target - whole.reduce((n, v) => n + v, 0);
  const order = exact.map((_, i) => i).sort((a, b) => exact[b] - whole[b] - (exact[a] - whole[a]) || a - b);
  for (const i of order) {
    if (left <= 0) break;
    whole[i] += 1;
    left -= 1;
  }
  return whole;
}

export interface SplitSentenceOptions {
  hasScenario: boolean;
  /** True only once the method test is tested; until then the served split is "current". */
  recommended: boolean;
  /** Include the last-year stocking what-if. False for hand over and the commentary. */
  whatIf: boolean;
}

export function splitSentence(
  rows: SplitRow[],
  range: string,
  opts: SplitSentenceOptions,
): { text: string; parts: Part[] } {
  const label = opts.recommended ? "Recommended split" : "Current forecast split";
  const shares = rows.map((r) => r.share);
  const lo = Math.min(...shares),
    hi = Math.max(...shares);
  const flat = hi - lo < 1;
  const base: Part[] = [];
  if (flat)
    base.push(
      { t: `${label} for ${range}: no monthly pattern, ` },
      ...(hi - lo < 0.05
        ? [{ n: pct(lo) }]
        : [{ n: pct(lo) }, { t: " to " }, { n: pct(hi) }]),
      { t: " a month." },
    );
  else {
    const low = rows[shares.indexOf(lo)],
      high = rows[shares.indexOf(hi)];
    base.push(
      { t: `${label} for ${range}: ${monthShort(low.month)} lowest at ` },
      { n: pct(lo) },
      { t: `, ${monthShort(high.month)} highest at ` },
      { n: pct(hi) },
      { t: "." },
    );
  }
  const repeats = rows.filter((r) => r.repeats !== null);
  let whatIf: Part[] = [];
  if (opts.whatIf && opts.hasScenario && repeats.length) {
    const values = repeats.map((r) => r.repeats!);
    const rlo = repeats[values.indexOf(Math.min(...values))],
      rhi = repeats[values.indexOf(Math.max(...values))];
    whatIf = [
      {
        t: `If wholesalers repeat last year's stocking (an assumption), ${monthShort(rlo.month)} drops to `,
      },
      { n: pct(rlo.repeats) },
      { t: ` and ${monthShort(rhi.month)} rises to ` },
      { n: pct(rhi.repeats) },
      { t: "." },
    ];
  }
  let parts: Part[];
  if (flat && whatIf.length) {
    // A flat split has nothing to say on its own: lead with the what-if, then the plain fact.
    const shareText = hi - lo < 0.05 ? pct(lo) : `${pct(lo)} to ${pct(hi)}`;
    parts = [
      ...whatIf,
      { t: " The current forecast split has no monthly pattern: " },
      { n: shareText },
      { t: " a month." },
    ];
    if (opts.recommended) parts[1] = { t: " The recommended split has no monthly pattern: " };
  } else parts = whatIf.length ? [...base, { t: " " }, ...whatIf] : base;
  return { text: parts.map((p) => ("t" in p ? p.t : p.n)).join(""), parts };
}

export function rangeLabel(months: string[]) {
  if (!months.length) return "the next 12 months";
  const a = months[0],
    b = months.at(-1)!;
  return `${monthShort(a)} ${a.slice(0, 4)} to ${monthShort(b)} ${b.slice(0, 4)}`;
}

export function methodText(rec: RecommendedMethod | undefined, kind: "split" | "order") {
  const m = kind === "split" ? rec?.split_method : rec?.order_method;
  if (!rec || rec.status !== "tested" || !m) return null;
  return m;
}

export interface ExportInput {
  rows: SplitRow[];
  run: RunStatus;
  model: string;
  product: string;
  /** Null until Alex enters one: no revenue column, nothing invented. */
  price: number | null;
  /** Units at plan only appear once Alex edits the plan or overrides a month. */
  showUnits: boolean;
}

/** The one table behind Copy table, the on-screen table and the Excel file. */
export function exportTable(input: ExportInput) {
  const bands = new Map(
    (input.run.forecast ?? [])
      .filter((r) => r.product === input.product && r.model === input.model)
      .map((r) => [r.date.slice(0, 7), r]),
  );
  const head = [
    "Month",
    "Orders forecast",
    "Low (80%)",
    "High (80%)",
    "Share %",
    ...(input.showUnits ? ["Units at plan"] : []),
    ...(input.price !== null ? ["Revenue A$ (assumed price)"] : []),
  ];
  const body = input.rows.map((r) => {
    const b = bands.get(r.month);
    const band = (v: number | null | undefined): string | number =>
      r.overridden ? "override" : v == null ? "" : Math.round(v);
    return [
      r.month,
      Math.round(r.forecast),
      band(b?.lower),
      band(b?.upper),
      r.active.toFixed(2),
      ...(input.showUnits ? [Math.round(r.units)] : []),
      ...(input.price !== null ? [Math.round(r.units * input.price)] : []),
    ];
  });
  return { head, body };
}

export function exportTsv(input: ExportInput) {
  const { head, body } = exportTable(input);
  return [head.join("\t"), ...body.map((r) => r.join("\t"))].join("\n");
}

export function handoverParts(input: {
  range: string;
  forecastTotal: number;
  total: number;
  price: number | null;
  planEdited: boolean;
}): Part[] {
  const parts: Part[] = [{ t: `${input.range}: ` }, { n: number(input.forecastTotal) }, { t: " units forecast." }];
  if (input.price !== null)
    parts.push(
      { t: ` At the ${input.planEdited ? "plan" : "forecast total"} and an assumed A$` },
      { n: input.price.toFixed(2) },
      { t: " a unit, that is " },
      { n: money(input.total * input.price) },
      { t: "." },
    );
  return parts;
}

export function handoverSentence(input: Parameters<typeof handoverParts>[0]) {
  return handoverParts(input)
    .map((p) => ("t" in p ? p.t : p.n))
    .join("");
}

export interface BrandRow {
  product: string;
  miss: Res<Miss> | undefined;
}
/** Brands with orders first, the rest under "No orders", the list capped unless asked for all. */
export function brandRows(
  products: string[],
  latestMiss: Record<string, Res<Miss>>,
  selected: string,
  showAll: boolean,
  cap = 8,
) {
  const rows = products.map((product): BrandRow => ({ product, miss: latestMiss[product] }));
  const active = rows.filter((r) => r.miss?.state === "ok" && (r.miss.data.actual_orders > 0 || r.miss.data.forecast > 0));
  const actual = (r: BrandRow) => (r.miss?.state === "ok" ? r.miss.data.actual_orders : 0);
  active.sort((a, b) => actual(b) - actual(a));
  const quiet = rows.filter((r) => !active.includes(r)).map((r) => r.product);
  let shown = showAll ? active : active.slice(0, cap);
  if (!showAll) {
    const mine = active.find((r) => r.product === selected);
    if (mine && !shown.includes(mine)) shown = [...shown.slice(0, cap - 1), mine];
  }
  return { shown, quiet, moreCount: active.length - shown.length };
}

export function commentaryDraft(input: {
  product: string;
  asOf: string;
  missText?: string;
  missNotes?: string[];
  flagText?: string;
  splitText?: string;
  handoverText?: string;
}) {
  return [
    `${input.product}, actuals to ${monthLong(input.asOf)}.`,
    input.missText,
    ...(input.missNotes ?? []).filter((n) => !/unexplained/i.test(n)).map(plainEngineText),
    input.flagText,
    input.splitText,
    input.handoverText,
    "Calendar effects are patterns the model found, not proven causes.",
  ]
    .filter(Boolean)
    .join(" ");
}

export const nextMonth = (asOf: string) => addMonths(asOf, 1);
export const monthOrder = (a: string, b: string) => monthIndex(a) - monthIndex(b);

export function arrivedFor(rows: Arrived[], product: string) {
  return rows.filter((r) => r.product === product);
}

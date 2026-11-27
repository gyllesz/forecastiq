import { lowerFirst, planTable, type PlanRow } from "./simple";
import { addMonths, monthLabel, number, signed } from "./format";
import { productName } from "./names";
import type { MixRow } from "./mix";

export interface AnalystEvent {
  id: string;
  month: string;
  name: string;
  percent: number;
  reason: string;
  enabled: boolean;
  /** Months over which the extra (or missing) units come back out of later orders; 1 when absent. */
  payback?: number;
}
export const PAYBACK_CHOICES = [1, 2, 3] as const;
/** Factors by `${runId}|${brand}`: a scenario belongs to one forecast and brand. */
export type EventStore = Record<string, AnalystEvent[]>;
/** A factor with its brand, as a submitted version records it and the change log compares it. */
export interface RunFactor extends AnalystEvent {
  product: string;
  payback: number;
}

/** Every factor Alex has for one run, on and off, across brands. */
export function runFactors(store: EventStore, runId: string): RunFactor[] {
  return Object.entries(store).flatMap(([key, events]) => {
    const cut = key.indexOf("|");
    if (cut < 0 || key.slice(0, cut) !== runId) return [];
    const product = key.slice(cut + 1);
    return events.map((e) => ({ id: e.id, product, month: e.month, name: e.name, percent: e.percent, reason: e.reason, enabled: e.enabled, payback: e.payback ?? 1 }));
  });
}
export interface EventRow extends PlanRow {
  originalUnits: number;
  delta: number;
  events: AnalystEvent[];
  /** Factors from earlier months whose payback lands in this month. */
  rippleFrom: AnalystEvent[];
}

/** Only months after the forecast's cutoff (the last month of actuals) take a factor. */
export function isFutureMonth(month: string, cutoff?: string): boolean {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && (!cutoff || month > cutoff);
}

export function parseImpact(text: string): number | null {
  if (!text.trim()) return null;
  const n = Number(text);
  return Number.isFinite(n) && n >= -100 && n <= 1000 ? n : null;
}

export function readEventStore(raw: string | null): EventStore {
  try {
    const value: unknown = JSON.parse(raw ?? "null");
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).flatMap(([key, items]) => {
      if (!Array.isArray(items)) return [];
      const events = items.filter((e): e is AnalystEvent => !!e && typeof e === "object"
        && typeof e.id === "string" && !!e.id
        && typeof e.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(e.month)
        && typeof e.name === "string" && !!e.name.trim() && e.name.length <= 100
        && typeof e.reason === "string" && !!e.reason.trim() && e.reason.length <= 300
        && typeof e.percent === "number" && parseImpact(String(e.percent)) !== null
        && typeof e.enabled === "boolean"
        && (e.payback === undefined || (PAYBACK_CHOICES as readonly unknown[]).includes(e.payback)));
      return [[key, events]];
    }));
  } catch {
    return {};
  }
}

/** Each percentage applies to the pre-event plan, including any existing manual override.
 * Wholesalers that buy extra in one month hold that stock and order less afterwards: each factor's
 * units come back out of the following months (spread over its payback), so the year total holds.
 * No month goes below zero; the shortfall moves to the month after. Events never mutate the engine
 * or change measured accuracy. */
export function applyEventsDetailed(rows: PlanRow[], events: AnalystEvent[], price: number | null, cutoff?: string) {
  const n = rows.length;
  const direct = rows.map((row) => (isFutureMonth(row.month, cutoff) ? events.filter((e) => e.enabled && e.month === row.month) : []));
  const shift = new Array<number>(n).fill(0);
  const ripple: AnalystEvent[][] = rows.map(() => []);
  let outside = 0;
  rows.forEach((row, i) => {
    const raw = direct[i].map((e) => (row.units * e.percent) / 100);
    const sum = raw.reduce((a, b) => a + b, 0);
    const applied = Math.max(0, row.units + sum) - row.units;
    shift[i] += applied;
    direct[i].forEach((e, k) => {
      const units = sum ? (raw[k] / sum) * applied : 0;
      const months = e.payback ?? 1;
      for (let j = 1; j <= months; j++) {
        if (i + j < n) {
          shift[i + j] -= units / months;
          if (!ripple[i + j].includes(e)) ripple[i + j].push(e);
        } else outside += units / months;
      }
    });
  });
  let carry = 0;
  const result = rows.map((row, i) => {
    let units = row.units + shift[i] + carry;
    carry = 0;
    if (units < 0) {
      carry = units;
      units = 0;
    }
    // The range column always shows the forecast's own 80% range; a factor month is marked beside its value.
    return {
      ...row, units, originalUnits: row.units, delta: units - row.units, events: direct[i], rippleFrom: ripple[i],
      revenue: price === null ? null : units * price,
    };
  });
  outside -= carry;
  const total = result.reduce((t, r) => t + r.units, 0);
  return { rows: result.map((r) => ({ ...r, share: total ? (r.units / total) * 100 : 0 })), outside };
}

export function applyEvents(rows: PlanRow[], events: AnalystEvent[], price: number | null, cutoff?: string): EventRow[] {
  return applyEventsDetailed(rows, events, price, cutoff).rows;
}

export const signedPercent = (n: number) => `${n > 0 ? "+" : ""}${n}%`;
const singleLine = (s: string) => s.replace(/[\r\n\t]+/g, " ");
export const eventDescription = (e: AnalystEvent) => `${singleLine(e.name)} (${signedPercent(e.percent)}): ${singleLine(e.reason)}`;

export const paybackLabel = (e: AnalystEvent) => `${singleLine(e.name)} (${monthLabel(e.month)})`;

export function eventTable(rows: EventRow[], price: number | null) {
  if (!rows.some((r) => r.events.length || r.rippleFrom.length)) return planTable(rows, price);
  const cell = (v: number | null) => v === null ? "" : Math.round(v);
  const head = ["Month", "Original units", "Adjusted units", "Change in units", "Low (80%)", "High (80%)", ...(price !== null ? ["Revenue A$"] : []), "Alex's assumptions"];
  const body: (string | number)[][] = rows.map((r) => [r.month, Math.round(r.originalUnits), Math.round(r.units), Math.round(r.delta), cell(r.low), cell(r.high), ...(price !== null ? [cell(r.revenue)] : []), [
    r.events.length ? `Assumption: ${r.events.map(eventDescription).join("; ")}` : "",
    r.rippleFrom.length ? `Payback: ${r.rippleFrom.map(paybackLabel).join("; ")}` : "",
  ].filter(Boolean).join(". ")]);
  const original = rows.reduce((n, r) => n + r.originalUnits, 0);
  const total = rows.reduce((n, r) => n + r.units, 0);
  body.push(["Year", Math.round(original), Math.round(total), Math.round(total - original), "", "", ...(price !== null ? [Math.round(total * price)] : []), "What-if assumptions; original forecast and measured accuracy unchanged."]);
  return { head, body };
}

// ---------------------------------------------------------------- wording for the approved design


/** The units a factor puts on its month, before any give-back. */
function directUnits(e: AnalystEvent, rows: { month: string; units: number; originalUnits?: number }[]) {
  const row = rows.find((r) => r.month === e.month);
  return row ? ((row.originalUnits ?? row.units) * e.percent) / 100 : 0;
}

/** The factor card's one sentence: "Adds 816 units in Jun 2026." */
export function factorSentence(e: AnalystEvent, rows: { month: string; units: number; originalUnits?: number }[]) {
  const u = directUnits(e, rows);
  return `${u < 0 ? "Cuts" : "Adds"} ${number(Math.abs(u))} units in ${monthLabel(e.month)}.`;
}

/** The add-factor preview's give-back: "The next month drops by 81 units in total." (verb agrees with 1 or more months) */
export function paybackSentence(months: number, percent: number, units: number) {
  const one = months === 1;
  const verb = percent >= 0 ? (one ? "drops" : "drop") : one ? "rises" : "rise";
  return `${one ? "The next month" : `The next ${months} months`} ${verb} by ${number(Math.abs(units))} units in total.`;
}

/** The switch has no visible label; its accessible name comes from the factor. */
export const switchLabel = (e: AnalystEvent) => `Include ${lowerFirst(singleLine(e.name))} in the forecast`;

/** The status line that replaces a removed card, beside Undo. */
export const removedStatus = (e: AnalystEvent) => `${singleLine(e.name)} removed.`;

/** The violet amount beside a factor month's value ("+816"), named on hover. */
export function factorMark(row: EventRow): { text: string; title: string } | null {
  if (!row.events.length && !row.rippleFrom.length) return null;
  const names = [
    ...row.events.map((e) => lowerFirst(singleLine(e.name))),
    ...(row.rippleFrom.length ? [`given back, ${row.rippleFrom.map((e) => lowerFirst(singleLine(e.name))).join(", ")}`] : []),
  ];
  return { text: signed(row.delta), title: names.join("; ") };
}

/** The note under a month Alex changed: "changed, from 9,771". */
export const changedNote = (fromUnits: number) => `changed, from ${number(fromUnits)}`;

/** Each switched-on factor's net effect on the 12-month total: what it adds less what comes back inside the 12 months. */
export function factorEffects(rows: EventRow[], events: AnalystEvent[]) {
  const months = rows.map((r) => r.month);
  return events
    .filter((e) => e.enabled && months.includes(e.month))
    .map((e) => {
      const direct = directUnits(e, rows);
      const payback = e.payback ?? 1;
      const at = months.indexOf(e.month);
      const outside = Array.from({ length: payback }, (_, k) => at + k + 1).filter((i) => i >= months.length).length;
      return { name: e.name, units: (direct * outside) / payback };
    });
}

const LONG = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const longMonth = (m: string) => `${LONG[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;
function monthList(months: string[]) {
  if (months.length === 1) return longMonth(months[0]);
  const sameYear = months.every((m) => m.slice(0, 4) === months[0].slice(0, 4));
  const names = months.map((m) => (sameYear ? LONG[Number(m.slice(5, 7)) - 1] : longMonth(m)));
  const list = `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  return sameYear ? `${list} ${months[0].slice(0, 4)}` : list;
}

/**
 * The Report's factor sentences, from the factor's name, units and months: "June 2026 includes the
 * end of financial year (+816 units); they come out of July 2026, which this forecast doesn't cover."
 */
export function factorSummary(rows: EventRow[], events: AnalystEvent[]) {
  const months = rows.map((r) => r.month);
  return events
    .filter((e) => e.enabled && months.includes(e.month))
    .map((e) => {
      const direct = directUnits(e, rows);
      const payback = e.payback ?? 1;
      const later = Array.from({ length: payback }, (_, k) => addMonths(e.month, k + 1));
      const inside = later.filter((m) => months.includes(m));
      const outside = later.filter((m) => !months.includes(m));
      const back = (direct * inside.length) / payback;
      const parts = [
        ...(inside.length ? [`${monthList(inside)} (${signed(-back)} units)`] : []),
        ...(outside.length ? [`${monthList(outside)}, which this forecast doesn't cover`] : []),
      ];
      return `${longMonth(e.month)} includes the ${lowerFirst(singleLine(e.name))} (${signed(direct)} units); they come ${direct < 0 ? "back in" : "out of"} ${parts.join(" and ")}.`;
    })
    .join(" ");
}

/** For the Excel copy: units by month and product, split by the same shares as Plan, plus the brand total. */
export function productMonthTable(rows: { month: string; units: number }[], mix: MixRow[]) {
  const sum = mix.reduce((n, r) => n + r.share, 0) || 1;
  const split = (units: number) => mix.map((r) => Math.round((units * r.share) / sum));
  const total = rows.reduce((n, r) => n + r.units, 0);
  return {
    head: ["Month", ...mix.map((r) => productName(r.name)), "Brand total"],
    body: [...rows.map((r) => [r.month, ...split(r.units), Math.round(r.units)]), ["Total", ...split(total), Math.round(total)]] as (string | number)[][],
  };
}

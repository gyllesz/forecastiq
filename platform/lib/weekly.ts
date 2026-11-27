// Ported from dashboard-next/lib/forecast.ts (buildView, accuracy, testWeeks, forecastTsv,
// writeSummary). Changes: weekly orders through the engine instead of a simulated
// sample, the engine's four calendar factors, history from per-customer weekly orders
// cut at the run's as_of, and a 4 to 12 week horizon.
import type {
  AdjustmentRow,
  CustomerWeeks,
  MethodChoice,
  RunStatus,
} from "./contract";
import { monthEnd, monthLong, number, shortDate, signed } from "./format";

export const FAMILIES = [
  "public_holidays",
  "eofy",
  "year_end",
  "pbs_price_changes",
] as const;
export const FACTOR_LABEL: Record<string, string> = {
  public_holidays: "Public holidays",
  eofy: "End of financial year",
  year_end: "Christmas and December",
  pbs_price_changes: "PBS price dates",
};
export const factorLabel = (id: string) =>
  FACTOR_LABEL[id] ?? id.replaceAll("_", " ");
/** Mid-sentence wording: keeps "Christmas" and "PBS" capitalised, lower-cases the rest. */
const FACTOR_PHRASE: Record<string, string> = {
  public_holidays: "public holidays",
  eofy: "the end of the financial year",
  year_end: "Christmas and December",
  pbs_price_changes: "PBS price dates",
};
export const factorPhrase = (id: string) =>
  FACTOR_PHRASE[id] ?? id.replaceAll("_", " ");

export interface Week {
  date: string;
  actual?: number;
  forecast?: number;
  before?: number;
  average?: number;
  low?: number;
  high?: number;
  range?: [number, number];
  families?: Record<string, number>;
  /** The calendar pattern view (calendar model with the switched-on patterns), when it is not the served forecast. */
  pattern?: number;
  patternRange?: [number, number];
}
export interface WeeklyView {
  product: string;
  model: string;
  weeks: Week[];
  history: Week[];
  historyFromCustomers: boolean;
  families: string[];
  effects: Record<string, number>;
  total: number;
  average: number;
  busiest: Week;
  disabled: string[];
  adjustmentsAvailable: boolean;
  historyEnd: string;
  /** The served forecast is the calendar model itself, so the switches change it. */
  servedIsPattern: boolean;
  /** A separate recent-average line only when it is not the served forecast. */
  showAverage: boolean;
  /** Switches are on and at least one pattern is counted. */
  patternsOn: boolean;
  /** Every forecast week is within 1% of the others: a busiest week would mean nothing. */
  flat: boolean;
}

export function customerHistory(customers: CustomerWeeks[], asOf: string) {
  const end = monthEnd(asOf);
  const totals = new Map<string, number>();
  for (const c of customers)
    for (const w of c.weeks)
      if (w.week <= end)
        totals.set(w.week, (totals.get(w.week) ?? 0) + w.orders);
  return [...totals.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, actual]) => ({ date, actual }));
}

/** The model the engine serves for this brand: the headline's, else the best ranked. */
export function servedModelOf(run: RunStatus, product: string, headlineModel?: string) {
  const have = new Set((run.forecast ?? []).filter((r) => r.product === product).map((r) => r.model));
  if (headlineModel && have.has(headlineModel)) return headlineModel;
  return [...(run.ranking ?? [])]
    .filter((r) => r.product === product && have.has(r.model))
    .sort((a, b) => a.rank - b.rank)[0]?.model;
}

export function buildWeeklyView(input: {
  run: RunStatus;
  product: string;
  asOf: string;
  adjustments: AdjustmentRow[] | null;
  customers: CustomerWeeks[] | null;
  enabled: Record<string, boolean>;
  horizon: number;
  /** The model the engine serves (headline). Defaults to the best ranked. */
  servedModel?: string;
}): WeeklyView {
  const { run, product, enabled } = input;
  const rows = (run.forecast ?? []).filter((r) => r.product === product);
  const model = servedModelOf(run, product, input.servedModel);
  if (!model) throw new Error("No weekly forecast was returned for this brand.");
  const servedIsPattern = model === "calendar_ridge";
  const adjustmentRows = (input.adjustments ?? []).filter(
    (r) => r.product === product,
  );
  const adjustmentsAvailable =
    rows.some((r) => r.model === "calendar_ridge") && adjustmentRows.length > 0;
  const adjustments = new Map(
    adjustmentRows.map((r) => [r.date.slice(0, 10), r]),
  );
  const history: Week[] = input.customers
    ? customerHistory(input.customers, input.asOf)
    : [
        ...new Map(
          (run.backtest ?? [])
            .filter((r) => r.product === product && r.model === model)
            .map((r) => [r.date.slice(0, 10), r.actual]),
        ).entries(),
      ]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, actual]) => ({ date, actual }));
  const historyEnd = history.at(-1)?.date ?? monthEnd(input.asOf);
  const effects: Record<string, number> = {};
  const withPatterns = (a: AdjustmentRow) =>
    Math.max(
      0,
      a.unadjusted +
        Object.entries(a.families).reduce(
          (n, [family, value]) => n + (enabled[family] === false ? 0 : value),
          0,
        ),
    );
  const weeks: Week[] = rows
    .filter((r) => r.model === model && r.date.slice(0, 10) > historyEnd)
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(0, input.horizon)
    .map((r) => {
      const date = r.date.slice(0, 10),
        a = adjustmentsAvailable ? adjustments.get(date) : undefined;
      // The served forecast is changed by the switches only when it is the calendar model.
      const forecast = a && servedIsPattern ? withPatterns(a) : r.predicted;
      if (a)
        for (const [family, value] of Object.entries(a.families))
          effects[family] = (effects[family] ?? 0) + value;
      const average = rows.find(
        (row) => row.model === "rolling_mean" && row.date.slice(0, 10) === date,
      )?.predicted;
      const low =
        r.lower === null
          ? undefined
          : Math.max(0, forecast - (r.predicted - r.lower));
      const high =
        r.upper === null
          ? undefined
          : Math.max(0, forecast + (r.upper - r.predicted));
      // The calendar pattern view keeps its own range, moved by the same switches.
      let pattern: number | undefined;
      let patternRange: [number, number] | undefined;
      if (a && !servedIsPattern) {
        pattern = withPatterns(a);
        const cal = rows.find((row) => row.model === "calendar_ridge" && row.date.slice(0, 10) === date);
        if (cal && cal.lower !== null && cal.upper !== null)
          patternRange = [
            Math.max(0, pattern - (cal.predicted - cal.lower)),
            Math.max(0, pattern + (cal.upper - cal.predicted)),
          ];
      }
      return {
        date,
        forecast,
        before: a?.unadjusted,
        average,
        low,
        high,
        range:
          low === undefined || high === undefined ? undefined : [low, high],
        pattern,
        patternRange,
        families: a
          ? Object.fromEntries(
              Object.entries(a.families).map(([family, value]) => [
                family,
                enabled[family] === false ? 0 : value,
              ]),
            )
          : undefined,
      };
    });
  if (!weeks.length)
    throw new Error("The engine returned no future weeks for this brand.");
  const families = [
    ...FAMILIES.filter((f) => f in effects),
    ...Object.keys(effects).filter(
      (f) =>
        !(FAMILIES as readonly string[]).includes(f) &&
        Math.abs(effects[f]) > 0.001,
    ),
  ];
  const disabled = families.filter((f) => enabled[f] === false);
  return {
    product,
    model,
    weeks,
    history,
    historyFromCustomers: !!input.customers,
    families,
    effects,
    total: weeks.reduce((n, w) => n + w.forecast!, 0),
    average: weeks.reduce((n, w) => n + (w.average ?? 0), 0),
    busiest: weeks.reduce((a, b) => (a.forecast! > b.forecast! ? a : b)),
    disabled,
    adjustmentsAvailable,
    historyEnd,
    servedIsPattern,
    showAverage: model !== "rolling_mean",
    patternsOn: adjustmentsAvailable && disabled.length < families.length,
    flat: (() => {
      const values = weeks.map((w) => w.forecast!);
      return Math.max(...values) - Math.min(...values) <= Math.max(...values) * 0.01;
    })(),
  };
}

export function testWeeks(run: RunStatus, product: string, model: string) {
  const byDate = new Map<
    string,
    { date: string; actual: number; forecast?: number; average?: number }
  >();
  const rows = (run.backtest ?? [])
    .filter((r) => r.product === product && r.model === model)
    .sort((a, b) => b.lead - a.lead);
  for (const r of rows) {
    const average = (run.backtest ?? []).find(
      (a) =>
        a.product === product &&
        a.model === "rolling_mean" &&
        a.origin === r.origin &&
        a.date === r.date,
    )?.predicted;
    byDate.set(r.date.slice(0, 10), {
      date: r.date.slice(0, 10),
      actual: r.actual,
      forecast: r.predicted,
      average,
    });
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** Fixed-date calendar events from the engine's stated calendar assumption. */
export function fixedEvents(date: string) {
  const start = new Date(date + "T00:00:00Z");
  const names: { family: string; name: string }[] = [];
  for (let i = 0; i < 7; i++) {
    const d = new Date(start.getTime() + i * 86400000);
    const m = d.getUTCMonth() + 1,
      day = d.getUTCDate();
    if (m === 6 && day === 30)
      names.push({ family: "eofy", name: "End of financial year" });
    if (m === 12 && day === 25)
      names.push({ family: "year_end", name: "Christmas Day" });
    if (m === 12 && day === 26)
      names.push({ family: "year_end", name: "Boxing Day" });
    if (m === 1 && day === 1)
      names.push({ family: "public_holidays", name: "New Year's Day" });
    if (m === 1 && day === 26)
      names.push({ family: "public_holidays", name: "Australia Day" });
    if (m === 4 && day === 25)
      names.push({ family: "public_holidays", name: "Anzac Day" });
    if ((m === 4 || m === 10) && day === 1)
      names.push({ family: "pbs_price_changes", name: "PBS price date" });
  }
  return names;
}

const safeCell = (text: string) => {
  const value = text.replace(/[\t\r\n]/g, " ");
  return /^\s*[=+@-]/.test(value) ? "'" + value : value;
};

/** Same rows as the table on screen: the headers and cells follow what the view shows. */
export function weeklyColumns(view: WeeklyView) {
  const head = [
    "Week starting",
    "Forecast",
    "Low",
    "High",
    ...(view.adjustmentsAvailable ? [view.servedIsPattern ? "Without calendar factors" : "Calendar pattern view"] : []),
    ...(view.showAverage ? ["Recent average"] : []),
    "Fixed calendar dates that week",
  ];
  const cell = (n: number | undefined) => (n === undefined ? "" : Math.round(n));
  const body = view.weeks.map((w) => [
    w.date,
    Math.round(w.forecast!),
    cell(w.low),
    cell(w.high),
    ...(view.adjustmentsAvailable ? [cell(view.servedIsPattern ? w.before : w.pattern)] : []),
    ...(view.showAverage ? [cell(w.average)] : []),
    safeCell(
      fixedEvents(w.date)
        .map((e) => e.name)
        .join("; "),
    ),
  ]);
  return { head, body };
}

export function weeklyTsv(view: WeeklyView) {
  const { head, body } = weeklyColumns(view);
  return [head.join("\t"), ...body.map((r) => r.join("\t"))].join("\n");
}

export function weeklySummary(
  view: WeeklyView,
  asOf: string,
  /** The tested order method, or null while its test is pending. Accuracy is quoted only from it. */
  method: MethodChoice | null,
) {
  const peak = view.busiest;
  const effects = Object.entries(view.effects)
    .filter(
      ([id, value]) => !view.disabled.includes(id) && Math.abs(value) >= 0.5,
    )
    .sort((x, y) => Math.abs(y[1]) - Math.abs(x[1]))
    .slice(0, 2);
  const range =
    peak.low === undefined || peak.high === undefined
      ? ""
      : `, likely between ${number(peak.low)} and ${number(peak.high)}`;
  const first = view.weeks[0].date;
  const sentences = [
    `${view.product}: ${number(view.total)} units are forecast over the ${view.weeks.length} weeks from ${shortDate(first)} ${first.slice(0, 4)} (weekly orders to ${monthLong(asOf)}).`,
    view.flat
      ? `Every week is forecast at about ${number(view.total / view.weeks.length)} units${range}.`
      : `The busiest week starts ${shortDate(peak.date)}, at ${number(peak.forecast!)} units${range}.`,
  ];
  if (effects.length)
    sentences.push(
      `The model found the largest calendar patterns around ${effects.map(([id, value]) => `${factorPhrase(id)} (${signed(value)} units)`).join(" and ")}; these are patterns, not proven causes.`,
    );
  if (view.showAverage && view.average > 0)
    sentences.push(
      `This is ${Math.abs((view.total / view.average - 1) * 100).toFixed(1)}% ${view.total >= view.average ? "above" : "below"} the recent-average forecast.`,
    );
  if (method && method.error !== null && method.baseline_error !== null)
    sentences.push(
      `In the method test the average miss was ${method.error.toFixed(1)}%, against ${method.baseline_error.toFixed(1)}% for ${method.baseline}.`,
    );
  if (view.disabled.length)
    sentences.push(
      `Excludes: ${view.disabled.map(factorLabel).join(", ")}. The likely range is not recalibrated for these switches.`,
    );
  return sentences.join(" ");
}

export interface CalendarRow {
  date: string;
  net: number;
  effects: { label: string; value: number }[];
  events: string[];
}

/** Weeks that contain a dated calendar event, with the engine's effect for that event's family. Weeks with only an engine pattern are left out. */
export function calendarRows(weeks: Week[]): CalendarRow[] {
  return weeks.flatMap((w) => {
    const dated = fixedEvents(w.date);
    if (!dated.length) return [];
    const families = new Set(dated.map((e) => e.family));
    const effects = Object.entries(w.families ?? {})
      .filter(([family]) => families.has(family))
      .map(([family, value]) => ({ label: factorLabel(family), value: Math.round(value) }))
      .filter((e) => e.value !== 0)
      .sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
    return [{ date: w.date, net: effects.reduce((n, e) => n + e.value, 0), effects, events: dated.map((e) => e.name) }];
  });
}

/** The tested finding (FINAL-REPORT, 2026-10-16): calendar factors did not improve accuracy. */
export const CALENDAR_TESTED =
  "We also tested public holidays, the end of the financial year, December and PBS price dates. None made the forecast more accurate, so the forecast leaves them out.";

export interface CalendarWeek {
  date: string;
  base: number;
  units: number;
  change: number;
  reasons: string[];
}

/** The served weekly forecast with the calendar effects added (the switch on the Weeks view). Never below zero. */
export function withCalendar(weeks: Week[]): CalendarWeek[] {
  return weeks.map((w) => {
    const base = Math.round(w.forecast ?? 0);
    const effects = Object.entries(w.families ?? {})
      .map(([family, value]) => ({ label: factorLabel(family), value: Math.round(value) }))
      .filter((e) => e.value !== 0)
      .sort((a, b) => Math.abs(b.value) - Math.abs(a.value));
    const units = Math.max(0, base + effects.reduce((n, e) => n + e.value, 0));
    return { date: w.date, base, units, change: units - base, reasons: effects.map((e) => e.label) };
  });
}

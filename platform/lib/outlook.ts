// Calendar-year outlook for finance: actuals so far, plan for the rest, last year. Units only;
// A$ appears once a price is entered. No budget and no price are assumed.
import type { BacktestRow, CustomersResponse, CustomerWeeks, Dataset } from "./contract";
import type { Engine } from "./engine";
import { monthShort, number } from "./format";
import { normaliseCustomers, WORKBOOK_ROUTE } from "./session";

export interface Outlook {
  year: string;
  asOf: string;
  /** Actual units January to the as-of month; null when any of those months has no reading. */
  soFar: number | null;
  /** Plan units for the months after the as-of month in the same calendar year. */
  rest: number;
  full: number | null;
  /** Actual units for the whole previous calendar year; null when the data does not cover it. */
  lastYear: number | null;
  /** Percent change of the expected full year on last year. */
  change: number | null;
}

/** Actual units by month for one brand: the run's backtest actuals, then the as-of month's own reading. */
export function monthlyActuals(backtest: BacktestRow[], product: string, latest?: { month: string; orders: number } | null) {
  const out: Record<string, number> = {};
  for (const r of backtest) if (r.product === product) out[r.date.slice(0, 7)] = r.actual;
  if (latest) out[latest.month] = latest.orders;
  return out;
}

/** A calendar year's units from monthly actuals; null unless all twelve months are there. */
export function yearFromActuals(actuals: Record<string, number>, year: string) {
  const months = Array.from({ length: 12 }, (_, i) => actuals[`${year}-${String(i + 1).padStart(2, "0")}`]);
  return months.every((v) => v !== undefined) ? months.reduce((n, v) => n + v, 0) : null;
}

/** Previous calendar year from the weekly order history (weeks counted by their start date). */
export function lastYearUnits(customers: CustomerWeeks[], year: string) {
  const weeks = new Set<string>();
  let total = 0;
  for (const c of customers)
    for (const w of c.weeks)
      if (w.week.startsWith(year)) {
        weeks.add(w.week);
        total += w.orders;
      }
  return weeks.size >= 52 ? total : null;
}

export function outlook(input: { asOf: string; actuals: Record<string, number>; plan: { month: string; units: number }[]; lastYear: number | null }): Outlook {
  const year = input.asOf.slice(0, 4);
  const months = Array.from({ length: Number(input.asOf.slice(5, 7)) }, (_, i) => `${year}-${String(i + 1).padStart(2, "0")}`);
  const known = months.map((m) => input.actuals[m]);
  const soFar = known.every((v) => v !== undefined) ? known.reduce((n, v) => n + v, 0) : null;
  const rest = input.plan.filter((r) => r.month.startsWith(year) && r.month > input.asOf).reduce((n, r) => n + r.units, 0);
  const full = soFar === null ? null : soFar + rest;
  const change = full !== null && input.lastYear ? (full / input.lastYear - 1) * 100 : null;
  return { year, asOf: input.asOf, soFar, rest, full, lastYear: input.lastYear, change };
}

export const signed = (n: number) => `${n > 0 ? "+" : ""}${number(n)}%`;

/** Rows for the screen and the export: [label, units, A$ when a price is set]. */
export function outlookTable(o: Outlook, price: number | null) {
  const prev = String(Number(o.year) - 1);
  const first = monthShort(`${o.year}-01`);
  const last = monthShort(o.asOf);
  const next = monthShort(`${o.year}-${String(Number(o.asOf.slice(5, 7)) + 1).padStart(2, "0")}`);
  const row = (label: string, units: number | null): (string | number)[] => {
    const u = units === null ? "n/a" : Math.round(units);
    return price === null ? [label, u] : [label, u, units === null ? "n/a" : Math.round(units * price)];
  };
  const body = [
    row(`${o.year} so far (${first} to ${last})`, o.soFar),
    row(o.asOf.endsWith("-12") ? `Rest of ${o.year}` : `Rest of ${o.year} (${next} to Dec)`, o.rest),
    row(`${o.year} expected`, o.full),
    row(`${prev} actual`, o.lastYear),
    price === null ? [`Change on ${prev}`, o.change === null ? "n/a" : signed(o.change)] : [`Change on ${prev}`, o.change === null ? "n/a" : signed(o.change), ""],
  ];
  return { head: price === null ? [`${o.year} outlook`, "Units"] : [`${o.year} outlook`, "Units", "Revenue A$"], body };
}

/**
 * Last year's units from the weekly orders, with the two reads Plan's Weeks view already makes
 * (the brand's weekly dataset, then its customers). No run is started. Null when unavailable.
 */
export async function loadLastYear(engine: Engine, product: string, asOf: string, signal?: AbortSignal) {
  const ds = await engine.post<Dataset>(WORKBOOK_ROUTE, { brands: [product], frequency: "weekly" }, undefined, signal);
  if (ds.state !== "ok") return null;
  const res = await engine.get<CustomersResponse>(`/datasets/${ds.data.id}/customers`, { as_of: asOf, product }, signal);
  if (res.state !== "ok") return null;
  return lastYearUnits(normaliseCustomers(res.data, product).customers, String(Number(asOf.slice(0, 4)) - 1));
}

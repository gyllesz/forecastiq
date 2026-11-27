// The test engine's overrides, submitted versions and change log, following the real engine
// (forecast-bench: forecastbench/outputs.py phasing and forecastbench/service.py split, submit and
// changes). Pure, so tests/unit/fixture.test.ts checks them.
import { applyEventsDetailed, type RunFactor } from "../lib/events";
import type { PlanRow } from "../lib/simple";

export interface StoredOverride {
  id: string;
  product: string;
  month: string;
  share?: number | null;
  units?: number | null;
  reason: string;
  by: string;
  created_at: string;
}
interface Month {
  date: string;
  forecast: number;
  percent: number;
  overridden?: boolean;
  override?: unknown;
  engine_share?: number;
  engine_units?: number;
}
interface PhasingBody {
  products?: { product: string; months: Month[] }[];
}

/** The engine's split_total: largest remainder to 0.01; the last month absorbs float residue. */
export function splitTotal(weights: number[], total: number, decimals = 2) {
  const scale = 10 ** decimals;
  const units = Math.round(total * scale);
  const sum = weights.reduce((n, w) => n + w, 0);
  const exact = weights.map((w) => (w / sum) * units);
  const allocated = exact.map((v) => Math.floor(v));
  const remaining = units - allocated.reduce((n, v) => n + v, 0);
  // numpy's stable argsort, reversed: the largest fraction first, a tie to the later month.
  const order = exact.map((_, i) => i).sort((a, b) => exact[a] - allocated[a] - (exact[b] - allocated[b]) || a - b).reverse();
  for (const i of order.slice(0, remaining)) allocated[i] += 1;
  const result = allocated.map((v) => v / scale);
  result[result.length - 1] = total - result.slice(0, -1).reduce((n, v) => n + v, 0);
  return result;
}

/** Units overrides replace a month; share overrides fix its share and rescale the rest, in units. */
export function applyOverrides<T extends PhasingBody>(value: T, overrides: StoredOverride[]): T {
  for (const p of value.products ?? []) {
    const months = p.months.map((m) => m.date.slice(0, 7));
    const applied = new Map<number, StoredOverride>();
    for (const o of overrides) if (o.product === p.product && months.includes(o.month)) applied.set(months.indexOf(o.month), o);
    if (!applied.size) continue;
    const engine = p.months.map((m) => m.engine_units ?? m.forecast);
    const engineShare = p.months.map((m) => m.engine_share ?? m.percent);
    const units = engine.slice();
    for (const [i, o] of applied) if (o.units != null) units[i] = o.units;
    const shares = [...applied].filter(([, o]) => o.share != null);
    if (shares.length) {
      const fixed = shares.reduce((n, [, o]) => n + o.share!, 0);
      const rest = units.map((_, i) => i).filter((i) => !shares.some(([k]) => k === i));
      const restTotal = rest.reduce((n, i) => n + units[i], 0);
      const total = units.reduce((n, u) => n + u, 0);
      const before = units.slice();
      for (const [i, o] of shares) units[i] = (total * o.share!) / 100;
      for (const i of rest) units[i] = restTotal > 0 ? ((before[i] / restTotal) * total * (100 - fixed)) / 100 : 0;
    }
    const percent = splitTotal(units, 100);
    p.months.forEach((m, i) =>
      Object.assign(m, { forecast: units[i], percent: percent[i], engine_units: engine[i], engine_share: engineShare[i], overridden: applied.has(i), override: applied.get(i) ?? null }),
    );
  }
  return value;
}

export interface VersionMonth {
  /** Share of the year with the switched-on factors, as the plan shows it: factors applied to the shares. */
  share: number;
  /** Units with the switched-on factors. */
  units: number;
  /** What the factors add to (or take from) this month's units. */
  factor_units: number;
  override: { id: string; by: string } | null;
}
export type Version = Record<string, { model?: string; factors: RunFactor[]; months: Record<string, VersionMonth> }>;

/** Alex's factors on a list of numbers by month, by the plan's own rules (lib/events.ts). */
function withFactors(months: string[], values: number[], factors: RunFactor[], cutoff?: string) {
  const rows = months.map((month, i) => ({ month, units: values[i], share: 0, low: null, high: null, revenue: null, overridden: false }) satisfies PlanRow);
  return applyEventsDetailed(rows, factors, null, cutoff).rows.map((r) => r.units);
}

/** The split a submitted version stores (and the change log compares): overrides and factors included. */
export function versionSplit(phasing: PhasingBody, factors: RunFactor[], cutoff?: string): Version {
  const out: Version = {};
  for (const p of phasing.products ?? []) {
    const mine = factors.filter((f) => f.product === p.product);
    const months = p.months.map((m) => m.date.slice(0, 7));
    const units = p.months.map((m) => m.forecast);
    const shares = withFactors(months, p.months.map((m) => m.percent), mine, cutoff);
    const adjusted = withFactors(months, units, mine, cutoff);
    out[p.product] = {
      factors: mine,
      months: Object.fromEntries(
        months.map((month, i) => {
          const o = p.months[i].override as { id: string; by: string } | null | undefined;
          return [month, { share: shares[i], units: adjusted[i], factor_units: adjusted[i] - units[i], override: o ? { id: o.id, by: o.by } : null }];
        }),
      ),
    };
  }
  return out;
}

/** Months that differ from the submitted version, with the engine's reasons. */
export function changeRows(before: Version, now: Version, sameRun: boolean) {
  const rows = [];
  for (const [product, current] of Object.entries(now))
    for (const [month, n] of Object.entries(current.months)) {
      const b = before[product]?.months[month];
      if (!b || (Math.abs(b.share - n.share) < 0.005 && Math.abs(b.units - n.units) < 0.5)) continue;
      const override = !!n.override && n.override.id !== b.override?.id;
      rows.push({
        product, month, now_is_actual: false,
        before_share: b.share, now_share: n.share, before_units: b.units, now_units: n.units, difference_units: n.units - b.units,
        reason: override ? "override" : sameRun ? "assumption_change" : "new_actuals",
        by: override ? n.override!.by : null,
      });
    }
  return rows;
}

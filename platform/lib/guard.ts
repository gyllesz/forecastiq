// Safety rule for the served monthly trend (added 16 Oct 2026, after the 2025 check, so untested).
// The 12-month smoothed trend extends the recent slope in a straight line; on a brand whose orders
// dipped it can run to zero or far above recent orders. Those brands use the 3-month average,
// which tied with the trend on 2025 (14.6% vs 15.5%, interval includes zero).
import type { ForecastRow } from "./contract";
import { monthLabel } from "./format";

export const GUARD = { low: 0.6, high: 1.6 } as const;

export interface Guard {
  tripped: boolean;
  reason: string;
  /** The 12-month total the plan should use: the served model's, or the 3-month average's when tripped. */
  total: number;
}

export function trendGuard(forecast: ForecastRow[], product: string, model: string): Guard {
  const pick = (m: string) =>
    forecast
      .filter((r) => r.product === product && r.model === m)
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(0, 12);
  const served = pick(model);
  const sum = (rows: ForecastRow[]) => rows.reduce((n, r) => n + Math.max(0, r.predicted), 0);
  const keep: Guard = { tripped: false, reason: "", total: sum(served) };
  if (model === "rolling_mean") return keep;
  const mean = pick("rolling_mean");
  if (served.length < 12 || mean.length < 12) return keep;
  const meanTotal = sum(mean);
  if (meanTotal <= 0) return keep;
  const trip = (why: string): Guard => ({ tripped: true, reason: `${why}, so this brand uses the 3-month average.`, total: meanTotal });
  const zero = served.find((r) => r.predicted <= 0.5);
  if (zero) return trip(`The recent trend would run ${product} down to zero by ${monthLabel(zero.date.slice(0, 7))}`);
  const ratio = keep.total / meanTotal;
  if (ratio < GUARD.low) return trip(`The recent trend would put ${product} ${Math.round((1 - ratio) * 100)}% below its recent orders over the year`);
  if (ratio > GUARD.high) return trip(`The recent trend would put ${product} ${Math.round((ratio - 1) * 100)}% above its recent orders over the year`);
  return keep;
}

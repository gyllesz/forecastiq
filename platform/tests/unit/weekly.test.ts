// Adapted from dashboard-next/tests/unit/view.test.ts, import-export.test.ts and
// cycles.test.ts (since removed) for the weekly data and its four calendar factors.
import { describe, expect, it } from "vitest";
import { buildWeeklyView, customerHistory, factorPhrase, servedModelOf, weeklySummary, weeklyTsv } from "@/lib/weekly";
import type { AdjustmentRow, CustomerWeeks, MethodChoice, RunStatus } from "@/lib/contract";

const weeks = Array.from({ length: 12 }, (_, i) => new Date(Date.UTC(2025, 6, 7 + i * 7)).toISOString().slice(0, 10));
const run: RunStatus = {
  id: "w", status: "completed", dataset_id: "d", backtest: [],
  ranking: [
    { product: "BRAND-A", model: "calendar_ridge", rank: 2, wape: 44, points: 48, folds: 4 },
    { product: "BRAND-A", model: "rolling_mean", rank: 1, wape: 36, points: 48, folds: 4 },
  ],
  forecast: weeks.flatMap((date) => [
    { product: "BRAND-A", model: "calendar_ridge", date, predicted: 110, lower: 90, upper: 130 },
    { product: "BRAND-A", model: "rolling_mean", date, predicted: 100, lower: null, upper: null },
  ]),
};
const adjustments: AdjustmentRow[] = weeks.map((date, i) => ({
  product: "BRAND-A", date, unadjusted: 80, net_events: 30, adjusted: 110, saved_forecast: 110, clipped: false,
  families: { public_holidays: i === 0 ? -50 : 30, eofy: i === 0 ? 80 : 0, year_end: 0, pbs_price_changes: 0 },
}));
const customers: CustomerWeeks[] = [
  { customer: "DELTA", rhythm: null, weeks: [{ week: "2025-06-23", orders: 40 }, { week: "2025-06-30", orders: 60 }, { week: "2025-07-07", orders: 999 }] },
  { customer: "API", rhythm: null, weeks: [{ week: "2025-06-30", orders: 5 }] },
];
// The engine serves the calendar model here (its headline says so).
const view = (enabled: Record<string, boolean> = {}, horizon = 12, servedModel: string | undefined = "calendar_ridge") =>
  buildWeeklyView({ run, product: "BRAND-A", asOf: "2025-06", adjustments, customers, enabled, horizon, servedModel });

it("cuts weekly history at the run's as_of and sums customers", () => {
  expect(customerHistory(customers, "2025-06")).toEqual([
    { date: "2025-06-23", actual: 40 },
    { date: "2025-06-30", actual: 65 },
  ]);
});

it("recomputes every week when a factor is switched off and clamps at zero", () => {
  const all = view();
  expect(all.weeks[0].forecast).toBe(110);
  const off = view({ eofy: false });
  expect(off.weeks[0].forecast).toBe(30);
  expect(off.weeks.every((w) => w.families?.eofy === 0)).toBe(true);
  expect(off.disabled).toEqual(["eofy"]);
  const none = view({ public_holidays: false, eofy: false });
  expect(none.weeks[1].forecast).toBe(80);
});

it("forecasts 4 to 12 weeks ahead", () => {
  expect(view({}, 4).weeks).toHaveLength(4);
  expect(view().weeks).toHaveLength(12);
});

it("copies Excel-ready columns with the without-factors column", () => {
  const lines = weeklyTsv(view()).split("\n");
  expect(lines[0].split("\t")).toEqual(["Week starting", "Forecast", "Low", "High", "Without calendar factors", "Recent average", "Fixed calendar dates that week"]);
  expect(lines[1].split("\t").slice(0, 6)).toEqual(["2025-07-07", "110", "90", "130", "80", "100"]);
});

it("drops the without-factors column when the engine has no weekly effects", () => {
  const v = buildWeeklyView({ run, product: "BRAND-A", asOf: "2025-06", adjustments: null, customers, enabled: {}, horizon: 12, servedModel: "calendar_ridge" });
  expect(v.adjustmentsAvailable).toBe(false);
  expect(weeklyTsv(v).split("\n").every((r) => r.split("\t").length === 6)).toBe(true);
});

const method: MethodChoice = { id: "calendar_ridge", name: "Calendar-aware average", sentence: "x", error: 30.2, baseline_error: 36, baseline: "the recent average" };

it("writes a summary that names patterns as patterns and quotes no accuracy while the method test is pending", () => {
  const text = weeklySummary(view({ eofy: false }), "2025-06", null);
  expect(text).toContain("patterns, not proven causes");
  expect(text).not.toMatch(/average miss|back-test|against 36/);
  expect(text).toContain("Excludes: End of financial year");
});

it("quotes accuracy only from the tested method", () => {
  const text = weeklySummary(view(), "2025-06", method);
  expect(text).toContain("In the method test the average miss was 30.2%, against 36.0% for the recent average.");
});

it("starts the summary at the first week of the table, not the last history week", () => {
  const v = view();
  const text = weeklySummary(v, "2025-06", null);
  expect(text).toContain(`over the 12 weeks from 7 Jul 2025`);
  expect(text).not.toContain("after");
});

it("writes calendar patterns with the right capitals", () => {
  expect(factorPhrase("year_end")).toBe("Christmas and December");
  expect(factorPhrase("pbs_price_changes")).toBe("PBS price dates");
  expect(factorPhrase("public_holidays")).toBe("public holidays");
});

describe("the served weekly forecast", () => {
  it("is the headline's model, not always the calendar model", () => {
    const v = view({}, 12, "rolling_mean");
    expect(v.model).toBe("rolling_mean");
    expect(v.weeks[0].forecast).toBe(100);
    expect(v.servedIsPattern).toBe(false);
    // The calendar pattern view sits beside it, with its own range, and the switches move that.
    expect(v.weeks[0].pattern).toBe(110);
    expect(view({ eofy: false }, 12, "rolling_mean").weeks[0].pattern).toBe(30);
    expect(view({ eofy: false }, 12, "rolling_mean").weeks[0].forecast).toBe(100);
  });
  it("falls back to the best ranked model when no headline model is given", () => {
    expect(servedModelOf(run, "BRAND-A")).toBe("rolling_mean");
    expect(servedModelOf(run, "BRAND-A", "not_in_run")).toBe("rolling_mean");
  });
  it("moves the range with the switches for the calendar model", () => {
    expect(view().weeks[0]).toMatchObject({ low: 90, high: 130 });
    expect(view({ eofy: false }).weeks[0]).toMatchObject({ low: 10, high: 50 });
  });
  it("moves the pattern view's range and the copied table with the switches", () => {
    const off = view({ eofy: false }, 12, "rolling_mean");
    expect(off.weeks[0].patternRange).toEqual([10, 50]);
    const lines = weeklyTsv(off).split("\n");
    expect(lines[0].split("\t")).toEqual(["Week starting", "Forecast", "Low", "High", "Calendar pattern view", "Fixed calendar dates that week"]);
    expect(lines[1].split("\t").slice(0, 5)).toEqual(["2025-07-07", "100", "", "", "30"]);
  });
  it("leaves the recent-average column out when the served forecast is the recent average", () => {
    expect(view({}, 12, "rolling_mean").showAverage).toBe(false);
    expect(view().showAverage).toBe(true);
  });
  it("says every week is about the same when the served forecast is flat", () => {
    const v = view({}, 12, "rolling_mean");
    expect(v.flat).toBe(true);
    const text = weeklySummary(v, "2025-06", null);
    expect(text).toContain("Every week is forecast at about 100 units.");
    expect(text).not.toContain("busiest week");
    expect(view({ eofy: false }).flat).toBe(false);
  });
  it("counts calendar factors only while a pattern is switched on", () => {
    expect(view().patternsOn).toBe(true);
    const all = { public_holidays: false, eofy: false, year_end: false, pbs_price_changes: false };
    expect(view(all).patternsOn).toBe(false);
  });
});

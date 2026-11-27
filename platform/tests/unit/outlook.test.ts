import { describe, expect, it } from "vitest";
import type { BacktestRow, CustomerWeeks } from "@/lib/contract";
import { lastYearUnits, monthlyActuals, outlook, outlookTable } from "@/lib/outlook";

const bt = (product: string, date: string, actual: number, model = "m"): BacktestRow => ({ product, model, date, origin: "", lead: 1, actual, predicted: 0 });
const plan = (months: string[], units = 100) => months.map((month) => ({ month, units }));
const jan = Array.from({ length: 12 }, (_, i) => `2025-${String(i + 1).padStart(2, "0")}`);

describe("monthlyActuals", () => {
  it("dedupes backtest rows by month, keeps only the brand, and lets the latest reading fill the as-of month", () => {
    const a = monthlyActuals([bt("A", "2025-01-01", 10, "x"), bt("A", "2025-01-01", 10, "y"), bt("B", "2025-01-01", 99)], "A", { month: "2025-07", orders: 5 });
    expect(a).toEqual({ "2025-01": 10, "2025-07": 5 });
  });
});

describe("lastYearUnits", () => {
  const weeks = (starts: string[]) => [{ customer: "c", rhythm: null, weeks: starts.map((week) => ({ week, orders: 10 })) }] satisfies CustomerWeeks[];
  it("sums weeks starting in the year across customers", () => {
    const all = Array.from({ length: 53 }, (_, i) => new Date(Date.UTC(2024, 0, 1 + 7 * i)).toISOString().slice(0, 10));
    expect(lastYearUnits(weeks(all), "2024")).toBe(530);
  });
  it("is null when the year is not fully covered", () => {
    expect(lastYearUnits(weeks(["2024-06-03", "2024-06-10"]), "2024")).toBeNull();
    expect(lastYearUnits([], "2024")).toBeNull();
  });
});

describe("outlook", () => {
  const actuals = Object.fromEntries(jan.slice(0, 6).map((m, i) => [m, 100 * (i + 1)]));
  it("adds actuals so far to the plan for the rest of the calendar year", () => {
    const o = outlook({ asOf: "2025-06", actuals, plan: plan([...jan.slice(6), "2026-01", "2026-02"]), lastYear: 5000 });
    expect(o).toMatchObject({ year: "2025", soFar: 2100, rest: 600, full: 2700, lastYear: 5000 });
    expect(o.change).toBeCloseTo(-46, 5);
  });
  it("counts only plan months inside the as-of year", () => {
    expect(outlook({ asOf: "2025-12", actuals: Object.fromEntries(jan.map((m) => [m, 1])), plan: plan(["2026-01"]), lastYear: null })).toMatchObject({ rest: 0, full: 12, change: null });
  });
  it("has no full year when an actual month is missing", () => {
    expect(outlook({ asOf: "2025-06", actuals: { "2025-01": 1 }, plan: plan(jan.slice(6)), lastYear: 10 })).toMatchObject({ soFar: null, full: null, change: null });
  });
  it("has no change when last year is zero", () => {
    expect(outlook({ asOf: "2025-06", actuals, plan: plan(jan.slice(6)), lastYear: 0 }).change).toBeNull();
  });
});

describe("outlookTable", () => {
  const o = outlook({ asOf: "2025-06", actuals: Object.fromEntries(jan.slice(0, 6).map((m) => [m, 100])), plan: plan(jan.slice(6)), lastYear: 1000 });
  it("shows units only without a price", () => {
    const t = outlookTable(o, null);
    expect(t.head).toEqual(["2025 outlook", "Units"]);
    expect(t.body.map((r) => r[0])).toEqual(["2025 so far (Jan to Jun)", "Rest of 2025 (Jul to Dec)", "2025 expected", "2024 actual", "Change on 2024"]);
    expect(t.body[2]).toEqual(["2025 expected", 1200]);
    expect(t.body[4]).toEqual(["Change on 2024", "+20%"]);
  });
  it("adds A$ once a price is entered", () => {
    const t = outlookTable(o, 2);
    expect(t.head).toEqual(["2025 outlook", "Units", "Revenue A$"]);
    expect(t.body[2]).toEqual(["2025 expected", 1200, 2400]);
    expect(t.body[4]).toEqual(["Change on 2024", "+20%", ""]);
  });
});

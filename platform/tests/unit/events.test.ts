import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyEvents, applyEventsDetailed, eventTable, isFutureMonth, parseImpact, readEventStore, runFactors, type AnalystEvent } from "@/lib/events";
import { planTable, type PlanRow } from "@/lib/simple";

const rows: PlanRow[] = [
  { month: "2025-07", units: 1000, share: 50, low: 800, high: 1200, revenue: 2000, overridden: false },
  { month: "2025-08", units: 1000, share: 50, low: 800, high: 1200, revenue: 2000, overridden: false },
];
const event = (patch: Partial<AnalystEvent> = {}): AnalystEvent => ({ id: "one", month: "2025-07", name: "Promotion", percent: 10, reason: "Brand team estimate", enabled: true, ...patch });

describe("Alex's monthly external factors", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2025, 5, 15));
  });
  afterEach(() => vi.useRealTimers());

  it("allows only months after the forecast cutoff, whatever today's date is", () => {
    expect(isFutureMonth("2025-06", "2025-06")).toBe(false);
    expect(isFutureMonth("2025-07", "2025-06")).toBe(true);
    expect(isFutureMonth("2026-13", "2025-06")).toBe(false);
  });
  it("stops applying a saved factor once its month is actual", () => {
    const events = [event(), event({ id: "two", month: "2025-08" })];
    const refreshed = applyEvents(rows, events, 2, "2025-07");
    expect(refreshed[0]).toMatchObject({ units: 1000, delta: 0, low: 800, high: 1200, events: [] });
    expect(refreshed[1]).toMatchObject({ units: 1100, delta: 100 });
  });

  it("changes the chosen month and its revenue, takes it back next month, and keeps the forecast's own 80% range on every month", () => {
    const result = applyEvents(rows, [event()], 2);
    expect(result[0]).toMatchObject({ units: 1100, originalUnits: 1000, delta: 100, revenue: 2200, low: 800, high: 1200 });
    expect(result[1]).toMatchObject({ units: 900, delta: -100, revenue: 1800, low: 800, high: 1200 });
    expect(result.reduce((n, r) => n + r.units, 0)).toBe(2000);
    expect(rows[0].units).toBe(1000);
  });
  it("adds factors against the original forecast without compounding and restores it when switched off", () => {
    expect(applyEvents(rows, [event(), event({ id: "two", percent: 20 })], 2)[0].units).toBe(1300);
    expect(applyEvents(rows, [event({ enabled: false })], 2)[0]).toMatchObject({ units: 1000, low: 800, high: 1200, events: [] });
  });
  it("floors combined reductions at zero, and ignores events outside this plan", () => {
    expect(applyEvents(rows, [event({ percent: -80 }), event({ id: "two", percent: -70 })], null)[0]).toMatchObject({ units: 0, delta: -1000, revenue: null });
    expect(applyEvents(rows, [event({ month: "2024-07" })], null)[0].units).toBe(1000);
  });
  it("exports original, adjusted, difference, names and reasons from the same calculation", () => {
    const result = applyEvents(rows, [event()], 2);
    const table = eventTable(result, 2);
    expect(table.head).toContain("Original units");
    expect(table.head).toContain("Alex's assumptions");
    expect(table.body[0]).toEqual(["2025-07", 1000, 1100, 100, 800, 1200, 2200, "Assumption: Promotion (+10%): Brand team estimate"]);
    expect(table.body[1].at(-1)).toBe("Payback: Promotion (Jul 2025)");
    expect(table.body.at(-1)?.slice(0, 4)).toEqual(["Year", 2000, 2000, 0]);
    expect(eventTable(applyEvents(rows, [], 2), 2)).toEqual(planTable(rows, 2));
  });
  it("rejects invalid inputs and malformed browser storage", () => {
    for (const value of ["", " ", "abc", "Infinity", "-101", "1001"]) expect(parseImpact(value)).toBeNull();
    expect(parseImpact("-25")).toBe(-25);
    expect(parseImpact("10.5")).toBe(10.5);
    expect(readEventStore("not json")).toEqual({});
    expect(readEventStore(JSON.stringify({ brandA: [event(), event({ percent: Infinity }), event({ name: "" })], brandB: "invalid" }))).toEqual({ brandA: [event()] });
  });
});

describe("factors ripple: wholesalers that buy extra in one month order less afterwards", () => {
  const three: PlanRow[] = ["2025-07", "2025-08", "2025-09", "2025-10"].map((month) => ({ month, units: 1000, share: 25, low: 800, high: 1200, revenue: null, overridden: false }));
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2025, 5, 15));
  });
  afterEach(() => vi.useRealTimers());

  it("takes the extra units back out of the next month by default, keeping the total", () => {
    const r = applyEvents(three, [event({ percent: 10 })], null);
    expect(r.map((x) => x.units)).toEqual([1100, 900, 1000, 1000]);
    expect(r[1]).toMatchObject({ delta: -100, low: 800, high: 1200 });
    expect(r[1].rippleFrom.map((e) => e.id)).toEqual(["one"]);
    expect(r.reduce((n, x) => n + x.units, 0)).toBe(4000);
  });
  it("spreads the payback over the chosen number of months", () => {
    expect(applyEvents(three, [event({ percent: 30, payback: 3 })], null).map((x) => x.units)).toEqual([1300, 900, 900, 900]);
  });
  it("a cut is followed by a refill", () => {
    expect(applyEvents(three, [event({ percent: -20 })], null).map((x) => x.units)).toEqual([800, 1200, 1000, 1000]);
  });
  it("never takes a month below zero; the rest moves to the month after", () => {
    expect(applyEvents(three, [event({ percent: 150 })], null).map((x) => x.units)).toEqual([2500, 0, 500, 1000]);
  });
  it("reports payback that falls after the last month shown", () => {
    const r = applyEventsDetailed(three, [event({ month: "2025-10", percent: 10 })], null);
    expect(r.rows.map((x) => x.units)).toEqual([1000, 1000, 1000, 1100]);
    expect(r.outside).toBe(100);
  });
  it("keeps stored factors without a payback and drops invalid ones", () => {
    const stored = readEventStore(JSON.stringify({ b: [event(), event({ id: "two", payback: 2 }), event({ id: "bad", payback: 9 })] }));
    expect(stored.b.map((e) => e.id)).toEqual(["one", "two"]);
  });
});

describe("the factors a submitted version records", () => {
  it("lists every factor of the run, on and off, with its brand", () => {
    const store = {
      "r1|BRAND-A": [event(), event({ id: "two", enabled: false, payback: 2 })],
      "r1|BRAND-B": [event({ id: "three", month: "2025-09" })],
      "r0|BRAND-A": [event({ id: "old" })],
    };
    expect(runFactors(store, "r1")).toEqual([
      { id: "one", product: "BRAND-A", month: "2025-07", name: "Promotion", percent: 10, reason: "Brand team estimate", enabled: true, payback: 1 },
      { id: "two", product: "BRAND-A", month: "2025-07", name: "Promotion", percent: 10, reason: "Brand team estimate", enabled: false, payback: 2 },
      { id: "three", product: "BRAND-B", month: "2025-09", name: "Promotion", percent: 10, reason: "Brand team estimate", enabled: true, payback: 1 },
    ]);
    expect(runFactors(store, "r2")).toEqual([]);
  });
});

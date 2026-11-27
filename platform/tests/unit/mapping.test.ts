import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { requestKey } from "@/lib/key";
import { detailOf, toRes } from "@/lib/engine";
import {
  channelYear,
  exportTsv,
  missSentence,
  splitRows,
  splitSentence,
  stockingFlags,
  usualDoh,
} from "@/lib/monthly";
import type { Miss, PhasingProduct, RunStatus } from "@/lib/contract";
import { addMonths, monthEnd } from "@/lib/format";

// An invented July 2025 answer in the contract v2 section 2 shape: a refill after June's run-down.
const JULY: Miss = {
  product: "BRAND-A", month: "2025-07", forecast_method: "mean3", forecast: 9800,
  actual_orders: 15000, pharmacy_sales: 10200, demand_part: 400, stock_before: 4577.2,
  stock_after: 9377.2, doh_before: 13.8, doh_after: 30.2, stock_part: 4800, unexplained: 0,
  channel_data: true,
  by_customer: [{ customer: "WHOLESALER ONE PTY LTD", actual: 5200, recent_average: 3300, difference: 1900 }],
  notes: ["Stock is estimated from days on hand and pharmacy sales, not measured."],
};

// An invented 2025 monthly series (orders, pharmacy sales, days on hand), January to July.
const SERIES: [number, number, number][] = [
  [9200, 9000, 31.0], [9500, 9300, 31.5], [9800, 9700, 31.0], [10100, 9950, 33.0],
  [9983, 10050, 34.1], [3487, 9929, 13.8], [15000, 9800, 30.2],
];
const missFor = (i: number): Miss => ({
  ...JULY, month: `2025-${String(i + 1).padStart(2, "0")}`, actual_orders: SERIES[i][0],
  pharmacy_sales: SERIES[i][1], doh_after: SERIES[i][2],
});

describe("request keys", () => {
  it("match scripts/build_fixtures.py: sorted query, sorted compact body", () => {
    expect(requestKey("GET", "/runs/r/miss", { product: "BRAND-A", month: "2025-07" })).toBe(
      "GET /runs/r/miss?month=2025-07&product=BRAND-A",
    );
    expect(requestKey("POST", "/runs", { }, { dataset_id: "d", as_of: "2025-06" })).toBe(
      'POST /runs {"as_of":"2025-06","dataset_id":"d"}',
    );
  });
});

describe("engine replies", () => {
  it("treat 404 as pending, 409 as unavailable and 405 as read only", () => {
    expect(toRes({ status: 404, body: {} }).state).toBe("pending");
    expect(toRes({ status: 409, body: { detail: "x" } })).toEqual({ state: "unavailable", detail: "x" });
    expect(toRes({ status: 405, body: {} }).state).toBe("readonly");
  });
  it("read FastAPI validation errors so an engine without as_of is detected", () => {
    const body = { detail: [{ type: "extra_forbidden", loc: ["body", "as_of"], msg: "Extra inputs are not permitted" }] };
    expect(detailOf(body)).toBe("body.as_of: Extra inputs are not permitted");
    const res = toRes({ status: 422, body });
    expect(res.state === "error" && /as_of/.test(res.detail)).toBe(true);
  });
});

describe("why we missed", () => {
  it("gives three facts and no share of the miss to stock", () => {
    expect(missSentence(JULY).text).toBe(
      "July orders were 5,200 above the 3-month average; pharmacy sales were 400 above it; wholesaler cover went from 13.8 to 30.2 days.",
    );
  });
  it("never attributes the miss to stock or demand", () => {
    const text = missSentence(JULY).text;
    expect(text).not.toMatch(/stock refill|run-down|was demand|unexplained|explained/i);
  });
  it("uses the engine's context sentence when present", () => {
    expect(missSentence({ ...JULY, context_sentence: "From the engine." }).text).toBe("From the engine.");
  });
  it("says below when orders came in under the average", () => {
    const text = missSentence({ ...JULY, actual_orders: 3487, pharmacy_sales: 9929, doh_before: 34.1, doh_after: 13.8 }).text;
    expect(text).toBe(
      "July orders were 6,313 below the 3-month average; pharmacy sales were 129 above it; wholesaler cover went from 34.1 to 13.8 days.",
    );
  });
  it("says plainly when a brand has no wholesaler stock data", () => {
    const text = missSentence({ ...JULY, channel_data: false, pharmacy_sales: null, doh_before: null, doh_after: null }).text;
    expect(text).toBe("July orders were 5,200 above the 3-month average. No wholesaler stock data for this brand.");
  });
});

describe("channel and stocking flags", () => {
  const miss = Object.fromEntries(SERIES.map((_, i) => [missFor(i).month, { state: "ok" as const, data: missFor(i) }]));
  const months = channelYear({ asOf: "2025-07", product: "BRAND-A", miss, backtest: [], arrivedMonths: ["2025-07"] });
  it("keeps the year to the run's cutoff and leaves later months unknown", () => {
    expect(months).toHaveLength(12);
    expect(months[6]).toMatchObject({ orders: 15000, pharmacy: 9800, doh: 30.2, isNew: true });
    expect(months[7]).toMatchObject({ known: false, orders: null });
  });
  it("flags June run-down and July refill at 20%", () => {
    const flags = stockingFlags(months, 20);
    expect(flags.map((f) => [f.month, f.kind, f.gap.toFixed(1)])).toEqual([
      ["2025-06", "run_down", "-64.9"],
      ["2025-07", "refill", "53.1"],
    ]);
    expect(stockingFlags(months, 70)).toEqual([]);
  });
  it("uses the median days on hand as usual cover", () => {
    expect(usualDoh(months)).toBe(31.0);
  });
});

describe("split", () => {
  const sample = JSON.parse(
    readFileSync(join(__dirname, "../fixtures/phasing-sample.json"), "utf8"),
  ) as { products: PhasingProduct[] };
  const phasing = sample.products[0];
  it("turns engine shares into units at Alex's plan and keeps an override", () => {
    const rows = splitRows({
      phasing, scenario: null, cover: "model", plan: 120000,
      overrides: [{ id: "o1", product: "BRAND-A", month: "2026-07", share: 9, reason: "promo", by: "Alex" }],
    });
    expect(rows[0]).toMatchObject({ month: "2026-01", share: 8.23 });
    // An engine that does not apply overrides itself: the other months still give up July's extra units.
    expect(rows[0].units).toBe(Math.round((9876 * (120000 - 10800)) / (120000 - 8.32 * 1200)));
    expect(rows.reduce((n, r) => n + r.units, 0)).toBe(120000);
    expect(rows[6]).toMatchObject({ active: 9, units: 10800 });
    expect(rows[6].overridden?.reason).toBe("promo");
  });
  it("holds the year total exactly after a month changes, in whole units", () => {
    // The engine's answer after Alex sets Jul 2026 to 9,000 of 106,900 units: every share, July's
    // included, comes back rounded to 0.01%, so the shares alone lose units.
    const share = (9000 / 106900) * 100;
    const others = phasing.months.reduce((n, m, i) => (i === 6 ? n : n + m.percent), 0);
    const changed: PhasingProduct = {
      ...phasing,
      months: phasing.months.map((m, i) => ({
        ...m,
        percent: i === 6 ? 8.42 : Math.round((m.percent / others) * (100 - share) * 100) / 100,
        engine_share: m.percent,
        override: i === 6 ? { id: "o1", product: "BRAND-A", month: "2026-07", share, reason: "promo", by: "Alex" } : null,
      })),
    };
    const rows = splitRows({ phasing: changed, scenario: null, cover: "model", plan: 106900, overrides: [] });
    expect(rows[6].units).toBe(9000);
    expect(rows.reduce((n, r) => n + r.units, 0)).toBe(106900);
    expect(rows.every((r) => Number.isInteger(r.units))).toBe(true);
    // With no change the engine's shares are used as they are.
    const plain = splitRows({ phasing, scenario: null, cover: "model", plan: 106900, overrides: [] });
    expect(plain.map((r) => r.units)).toEqual(phasing.months.map((m) => (m.percent / 100) * 106900));
  });
  it("calls the served split the current forecast split while the method test is pending", () => {
    const rows = splitRows({ phasing, scenario: null, cover: "model", plan: 120000, overrides: [] });
    const text = splitSentence(rows, "2026", { hasScenario: false, recommended: false, whatIf: true }).text;
    expect(text).toBe("Current forecast split for 2026: no monthly pattern, 8.23% to 8.41% a month.");
    expect(text).not.toMatch(/Recommended/);
  });
  it("says Recommended only once the method is tested", () => {
    const rows = splitRows({ phasing, scenario: null, cover: "model", plan: 120000, overrides: [] });
    expect(splitSentence(rows, "2026", { hasScenario: false, recommended: true, whatIf: true }).text).toMatch(/^Recommended split for 2026/);
  });
  it("copies an Excel table without formula-like cells", () => {
    const rows = splitRows({ phasing, scenario: null, cover: "model", plan: 120000, overrides: [] });
    const run = { id: "r", status: "completed", dataset_id: "d", forecast: [] } as RunStatus;
    const tsv = exportTsv({ rows, run, model: "flow_damped", product: "BRAND-A", price: 100, showUnits: true });
    const lines = tsv.split("\n");
    expect(lines).toHaveLength(13);
    expect(lines[1].split("\t")).toEqual(["2026-01", "8837", "", "", "8.23", "9876", "987600"]);
  });
});

describe("dates", () => {
  it("moves months across years and finds month ends", () => {
    expect(addMonths("2025-12", 1)).toBe("2026-01");
    expect(addMonths("2025-01", -1)).toBe("2024-12");
    expect(monthEnd("2025-06")).toBe("2025-06-30");
  });
});

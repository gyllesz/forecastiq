// The test engine's submitted versions and overrides follow the real engine (forecast-bench).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applyOverrides, changeRows, versionSplit } from "../fixture-versions";
import type { PhasingProduct } from "@/lib/contract";
import type { RunFactor } from "@/lib/events";

const sample = () =>
  JSON.parse(readFileSync(join(__dirname, "../fixtures/phasing-sample.json"), "utf8")) as { products: PhasingProduct[] };
const override = { id: "o1", product: "BRAND-A", month: "2026-07", share: (9000 / 106900) * 100, reason: "promo", by: "Alex", created_at: "" };
const eofy = (patch: Partial<RunFactor> = {}): RunFactor => ({
  id: "f1", product: "BRAND-A", month: "2026-06", name: "End of financial year", percent: 10, reason: "Wholesalers buy ahead of 30 June.", enabled: true, payback: 1, ...patch,
});

describe("test engine: a share override", () => {
  it("keeps the units total and rounds the shares to 0.01% so they add to exactly 100%", () => {
    const value = sample();
    const before = value.products[0].months.map((m) => ({ ...m }));
    const months = applyOverrides(value, [override]).products[0].months;
    expect(months.reduce((n, m) => n + m.percent, 0)).toBeCloseTo(100, 9);
    expect(months.every((m) => Math.abs(m.percent * 100 - Math.round(m.percent * 100)) < 1e-6 || m === months.at(-1))).toBe(true);
    const total = before.reduce((n, m) => n + m.forecast, 0);
    expect(months.reduce((n, m) => n + m.forecast, 0)).toBeCloseTo(total, 6);
    expect(months[6]).toMatchObject({ overridden: true, engine_share: before[6].percent, engine_units: before[6].forecast });
    expect(months[6].forecast).toBeCloseTo((total * override.share) / 100, 6);
    expect(months[6].override?.share).toBe(override.share);
  });
});

describe("test engine: a submitted version keeps its factors", () => {
  it("records every factor, on and off, and the numbers with the switched-on ones included", () => {
    const phasing = sample();
    const base = phasing.products[0].months;
    const version = versionSplit(phasing, [eofy(), eofy({ id: "f2", month: "2026-03", enabled: false })], "2025-12");
    const brand = version["BRAND-A"];
    expect(brand.factors.map((f) => [f.id, f.enabled])).toEqual([["f1", true], ["f2", false]]);
    expect(brand.months["2026-06"].share).toBeCloseTo(base[5].percent * 1.1, 9);
    expect(brand.months["2026-06"].units).toBeCloseTo(base[5].forecast * 1.1, 9);
    expect(brand.months["2026-06"].factor_units).toBeCloseTo(base[5].forecast * 0.1, 9);
    // Wholesalers order the extra back in July.
    expect(brand.months["2026-07"].units).toBeCloseTo(base[6].forecast - base[5].forecast * 0.1, 9);
    expect(brand.months["2026-03"].share).toBe(base[2].percent);
  });
  it("compares later numbers with the factor-included version", () => {
    const phasing = sample();
    const submitted = versionSplit(phasing, [eofy()], "2025-12");
    expect(changeRows(submitted, versionSplit(phasing, [eofy()], "2025-12"), true)).toEqual([]);
    const off = changeRows(submitted, versionSplit(phasing, [eofy({ enabled: false })], "2025-12"), true);
    expect(off.map((r) => [r.month, r.reason])).toEqual([["2026-06", "assumption_change"], ["2026-07", "assumption_change"]]);
    expect(off[0].before_share).toBeCloseTo(phasing.products[0].months[5].percent * 1.1, 9);
    expect(off[0].now_share).toBe(phasing.products[0].months[5].percent);
  });
});

import { describe, expect, it } from "vitest";
import type { ForecastRow } from "@/lib/contract";
import { trendGuard } from "@/lib/guard";

const months = ["2025-07", "2025-08", "2025-09", "2025-10", "2025-11", "2025-12", "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06"];
const rows = (product: string, model: string, values: number[]) =>
  values.map((v, i) => ({ product, model, date: `${months[i]}-01`, predicted: v, lower: v * 0.8, upper: v * 1.2 })) as unknown as ForecastRow[];
// Invented: the 12-month smoothed trend falls to zero; the 3-month average is 8,000.
const falling = [
  ...rows("BRAND-A", "holt_w12", [6600, 5600, 4500, 3500, 2400, 1300, 200, 0, 0, 0, 0, 0]),
  ...rows("BRAND-A", "rolling_mean", Array(12).fill(8000)),
];

describe("trendGuard", () => {
  it("switches a brand whose trend runs to zero to the 3-month average and says when", () => {
    const g = trendGuard(falling, "BRAND-A", "holt_w12");
    expect(g.tripped).toBe(true);
    expect(g.total).toBe(8000 * 12);
    expect(g.reason).toBe("The recent trend would run BRAND-A down to zero by Feb 2026, so this brand uses the 3-month average.");
  });

  it("switches a brand whose trend runs far above recent orders", () => {
    const f = [...rows("BRAND-B", "holt_w12", Array(12).fill(11000)), ...rows("BRAND-B", "rolling_mean", Array(12).fill(2500))];
    const g = trendGuard(f, "BRAND-B", "holt_w12");
    expect(g.tripped).toBe(true);
    expect(g.reason).toBe("The recent trend would put BRAND-B 340% above its recent orders over the year, so this brand uses the 3-month average.");
  });

  it("keeps the trend when it stays within 60% to 160% of the 3-month average", () => {
    const f = [...rows("BRAND-C", "holt_w12", Array(12).fill(7300)), ...rows("BRAND-C", "rolling_mean", Array(12).fill(6800))];
    expect(trendGuard(f, "BRAND-C", "holt_w12")).toEqual({ tripped: false, reason: "", total: 7300 * 12 });
  });

  it("does nothing when the brand is already served by the 3-month average", () => {
    expect(trendGuard(falling, "BRAND-A", "rolling_mean").tripped).toBe(false);
  });
});

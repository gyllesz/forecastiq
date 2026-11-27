import { describe, expect, it } from "vitest";
import type { Miss } from "@/lib/contract";
import type { Res } from "@/lib/engine";
import type { SplitRow } from "@/lib/monthly";
import {
  brandFacts,
  factsFromActuals,
  demandCheck,
  niceRound,
  planRows,
  planTable,
  reportSummary,
  restockSentence,
  snapshotSentence,
  type BrandFacts,
} from "@/lib/simple";

// Invented June 2025 facts (the synthetic demo data's BRAND-A): orders fell, pharmacies kept selling.
const A_JUNE: BrandFacts = {
  product: "BRAND-A",
  month: "2025-06",
  orders: 3487,
  usualOrders: 9961,
  pharmacy: 9929,
  usualPharmacy: 9900,
  doh: 13.8,
  dohBefore: 32.7,
  usualDoh: 32.7,
};

const text = (r: { text: string }) => r.text;

describe("snapshot sentence", () => {
  it("orders fell while pharmacy sales held: demand did not drop, with the figures in it", () => {
    expect(text(snapshotSentence(A_JUNE))).toBe(
      "June orders fell 65% to 3,487 units, but pharmacies still sold 9,929 units. Wholesalers ran stock down to 13.8 days, against a usual 32.7 days. Demand did not drop.",
    );
  });

  it("keeps numbers as their own parts, coloured like their chart series", () => {
    const figures = snapshotSentence(A_JUNE).parts.filter((p) => "n" in p);
    expect(figures).toEqual([{ n: "65%" }, { n: "3,487", tone: "orders" }, { n: "9,929", tone: "pharmacy" }, { n: "13.8", tone: "stock" }, { n: "32.7" }]);
  });

  it("never says demand did not drop when pharmacy sales fell too", () => {
    const s = text(snapshotSentence({ ...A_JUNE, pharmacy: 6000 }));
    expect(s).toBe("June orders fell 65% to 3,487 units, and pharmacy sales fell 39% to 6,000 units. Wholesalers ran stock down to 13.8 days, against a usual 32.7 days. Demand dropped too.");
    expect(s).not.toContain("did not drop");
  });

  it("orders above pharmacy sales: stocking up, orders ran ahead of demand", () => {
    const b: BrandFacts = { product: "BRAND-B", month: "2025-06", orders: 10452, usualOrders: 7000, pharmacy: 6886, usualPharmacy: 6900, doh: 41.2, dohBefore: 30.1, usualDoh: 30.5 };
    expect(text(snapshotSentence(b))).toBe(
      "June orders rose 49% to 10,452 units, more than pharmacies sold (6,886 units). Wholesalers built stock up to 41.2 days, against a usual 30.5 days. Orders ran ahead of demand.",
    );
  });

  it("no pharmacy data: orders only, no claim about demand", () => {
    const f: BrandFacts = { product: "BRAND-F", month: "2025-06", orders: 2300, usualOrders: 2000, pharmacy: null, usualPharmacy: null, doh: null, dohBefore: null, usualDoh: null };
    const s = text(snapshotSentence(f));
    expect(s).toBe("June orders rose 15% to 2,300 units. No pharmacy sales data to check demand.");
    expect(s).not.toMatch(/demand (did not|dropped|rose|held|was)/i);
  });

  it("orders in line with pharmacy sales: real demand, steady", () => {
    const c: BrandFacts = { product: "BRAND-C", month: "2025-06", orders: 4776, usualOrders: 4700, pharmacy: 4703, usualPharmacy: 4650, doh: 30.1, dohBefore: 30.0, usualDoh: 30.2 };
    expect(text(snapshotSentence(c))).toBe("June orders held at 4,776 units, in line with pharmacy sales of 4,703 units. Demand was steady.");
  });

  it("drops the stock clause when there is no stock data", () => {
    const s = text(snapshotSentence({ ...A_JUNE, doh: null, dohBefore: null, usualDoh: null }));
    expect(s).toBe("June orders fell 65% to 3,487 units, but pharmacies still sold 9,929 units. Demand did not drop.");
  });

  it("agrees with the brand panel's verdict for every brand", () => {
    for (const f of JUNE) {
      const kind = demandCheck([f])[0]?.kind;
      const s = text(snapshotSentence(f));
      if (kind === "stocking") expect(s).toContain("Orders ran ahead of demand.");
      if (kind === "using") expect(s).toMatch(/Demand (did not drop|dropped too)\./);
      if (kind === "real") expect(s).toContain("in line with pharmacy sales");
      if (kind === "unknown") expect(s).toContain("No pharmacy sales data");
    }
  });
});

// Invented June 2025 facts for six brands, plus the edge cases.
const JUNE: BrandFacts[] = [
  A_JUNE,
  { product: "BRAND-B", month: "2025-06", orders: 10452, usualOrders: 7000, pharmacy: 6886, usualPharmacy: 6900, doh: 41.2, dohBefore: 30.1, usualDoh: 30.5 },
  { product: "BRAND-C", month: "2025-06", orders: 4776, usualOrders: 4700, pharmacy: 4703, usualPharmacy: 4650, doh: 30.1, dohBefore: 30.0, usualDoh: 30.2 },
  { product: "BRAND-D", month: "2025-06", orders: 3900, usualOrders: 4800, pharmacy: 5000, usualPharmacy: 4950, doh: 25.0, dohBefore: 28.0, usualDoh: 29.0 },
  { product: "BRAND-F", month: "2025-06", orders: 2300, usualOrders: 2000, pharmacy: null, usualPharmacy: null, doh: null, dohBefore: null, usualDoh: null },
  { product: "BRAND-G", month: "2025-06", orders: 0, usualOrders: 0, pharmacy: null, usualPharmacy: null, doh: null, dohBefore: null, usualDoh: null },
];

describe("all brands in the month", () => {
  const items = demandCheck(JUNE, "BRAND-A");

  it("lists using stock, then stocking up, then real demand, then can't tell", () => {
    expect(items.map((i) => i.kind)).toEqual(["using", "stocking", "real", "unknown"]);
  });

  it("using stock: the current brand only adds the refill; others say the gap", () => {
    expect(items[0].products).toEqual(["BRAND-A", "BRAND-D"]);
    expect(items[0].text).toBe("BRAND-A (this brand), refill order likely in July; BRAND-D, orders 22% under pharmacy sales");
  });

  it("stocking up: orders more than 15% over pharmacy sales", () => {
    expect(items[1].products).toEqual(["BRAND-B"]);
    expect(items[1].text).toBe("BRAND-B, orders 52% over pharmacy sales");
  });

  it("real demand: a plain list of brands within 15%", () => {
    expect(items[2].text).toBe("BRAND-C");
  });

  it("can't tell: no pharmacy sales data; brands with no orders left out", () => {
    expect(items[3].products).toEqual(["BRAND-F"]);
    expect(items[3].text).toBe("BRAND-F, no pharmacy sales data");
    expect(items.flatMap((i) => i.products)).not.toContain("BRAND-G");
  });

  it("a gap of exactly 15% is not flagged", () => {
    const f: BrandFacts = { ...JUNE[2], orders: 1150, pharmacy: 1000 };
    expect(demandCheck([f])[0].kind).toBe("real");
  });

  it("nothing to list gives an empty list", () => {
    expect(demandCheck([])).toEqual([]);
  });
});

describe("brand facts from the engine's miss answers", () => {
  const miss = (month: string, orders: number, pharmacy: number | null, doh: number | null, doh_before: number | null, forecast = 0): Res<Miss> => ({
    state: "ok",
    data: {
      product: "BRAND-A", month, forecast_method: "mean3", forecast, actual_orders: orders, pharmacy_sales: pharmacy,
      demand_part: null, stock_before: null, stock_after: null, doh_before, doh_after: doh, stock_part: null, unexplained: null,
      channel_data: pharmacy !== null, by_customer: [], notes: [],
    },
  });
  const months = {
    "2025-03": miss("2025-03", 9800, 9700, 31.0, 30.0),
    "2025-04": miss("2025-04", 10100, 9950, 33.0, 31.0),
    "2025-05": miss("2025-05", 9983, 10050, 34.1, 33.0),
    "2025-06": miss("2025-06", 3487, 9929, 13.8, 34.1, 9961),
  };

  it("usual is the average of the three months before", () => {
    const f = brandFacts("BRAND-A", "2025-06", months)!;
    expect(f.usualOrders).toBe(9961);
    expect(f.usualPharmacy).toBeCloseTo(9900, 0);
    expect(f.usualDoh).toBeCloseTo(32.7, 2);
    expect(f.orders).toBe(3487);
    expect(f.dohBefore).toBe(34.1);
  });

  it("an incomplete three months gives no usual rather than a partial one", () => {
    const f = brandFacts("BRAND-A", "2025-06", { ...months, "2025-04": { state: "pending" } })!;
    expect(f.usualDoh).toBeNull();
    expect(f.usualPharmacy).toBeNull();
  });

  it("no answer for the month gives no facts", () => {
    expect(brandFacts("BRAND-A", "2025-07", months)).toBeNull();
  });
});

describe("facts for uploaded files with orders only", () => {
  const actuals = { "2025-03": 1030, "2025-04": 1040, "2025-05": 1050, "2025-06": 1600 };

  it("usual is the average of the three months of orders before", () => {
    const f = factsFromActuals("ALPHA", "2025-06", actuals)!;
    expect(f.orders).toBe(1600);
    expect(f.usualOrders).toBe(1040);
    expect(f.pharmacy).toBeNull();
    expect(f.doh).toBeNull();
    expect(text(snapshotSentence(f))).toBe("June orders rose 54% to 1,600 units. No pharmacy sales data to check demand.");
  });

  it("no usual without all three months", () => {
    expect(factsFromActuals("ALPHA", "2025-06", { "2025-06": 1600, "2025-05": 1050 })!.usualOrders).toBeNull();
  });

  it("no facts without the month itself", () => {
    expect(factsFromActuals("ALPHA", "2025-07", actuals)).toBeNull();
  });
});

describe("report summary", () => {
  it("the approved template: brand, orders against the three months before, pharmacy sales, stock and the refill", () => {
    expect(reportSummary({ facts: A_JUNE, expectRefill: true })).toBe(
      "Brand A: June orders were 3,487 units, 65% below the March to May average, while pharmacies sold 9,929 units. Wholesalers ran their stock down to 13.8 days against a usual 32.7 days, so a refill order is likely in July.",
    );
  });

  it("no price and no plan in the summary: the 12 months and A$ sit in the Report headline", () => {
    expect(reportSummary({ facts: A_JUNE, expectRefill: false })).not.toMatch(/A\$|refill|12 months|plan/);
  });

  it("no pharmacy or stock data: orders only", () => {
    const f: BrandFacts = { product: "BRAND-F", month: "2025-06", orders: 2300, usualOrders: 2000, pharmacy: null, usualPharmacy: null, doh: null, dohBefore: null, usualDoh: null };
    expect(reportSummary({ facts: f, expectRefill: false })).toBe("Brand F: June orders were 2,300 units, 15% above the March to May average.");
  });
});

const row = (month: string, share: number, plan = 87300, overridden = false): SplitRow => ({
  month, forecast: 7275.55, share, equal: 8.33, past: null, repeats: null, hold4: null, active: share,
  units: (share / 100) * plan, overridden: overridden ? { id: "o1", product: "BRAND-A", month, reason: "r", by: "Alex" } : undefined,
  engineShare: share, engineForecast: 7275.55,
});

describe("plan table", () => {
  const rows = [row("2025-07", 8.33), row("2026-06", 8.34)];
  const bands = [
    { product: "BRAND-A", model: "holt_w12", date: "2025-07-01T00:00:00.000", predicted: 7282, lower: 6110, upper: 8454 },
    { product: "BRAND-A", model: "holt_w12", date: "2026-06-01T00:00:00.000", predicted: 7269, lower: 6097, upper: 8441 },
    { product: "BRAND-A", model: "rolling_mean", date: "2025-07-01T00:00:00.000", predicted: 7102, lower: 1, upper: 2 },
  ];

  it("units from the served split; the served model's range, as a share of its forecast, around those units", () => {
    const out = planRows({ rows, forecast: bands, model: "holt_w12", product: "BRAND-A", price: null });
    expect(out.map((r) => Math.round(r.units))).toEqual([7272, 7281]);
    expect(out[0].low).toBeCloseTo((6110 / 7282) * out[0].units, 6);
    expect(out[0].high).toBeCloseTo((8454 / 7282) * out[0].units, 6);
    expect(out[0].low!).toBeLessThan(out[0].units);
    expect(out[0].high!).toBeGreaterThan(out[0].units);
    expect(out[0].revenue).toBeNull();
  });

  it("revenue is units times the entered price", () => {
    const out = planRows({ rows, forecast: bands, model: "holt_w12", product: "BRAND-A", price: 10 });
    expect(Math.round(out[0].revenue!)).toBe(72721);
  });

  it("every month has a numeric range, an overridden one too", () => {
    const out = planRows({ rows: [row("2025-07", 9.5, 87300, true)], forecast: bands, model: "holt_w12", product: "BRAND-A", price: null });
    expect(out[0].low).toBeCloseTo((6110 / 7282) * out[0].units, 6);
    expect(out[0].overridden).toBe(true);
  });

  it("the table for Excel has a Year row and revenue only with a price", () => {
    const plain = planTable(planRows({ rows, forecast: bands, model: "holt_w12", product: "BRAND-A", price: null }), null);
    expect(plain.head).toEqual(["Month", "Units", "Low (80%)", "High (80%)"]);
    expect(plain.body.at(-1)).toEqual(["Year", 14553, "", ""]);
    const priced = planTable(planRows({ rows, forecast: bands, model: "holt_w12", product: "BRAND-A", price: 10 }), 10);
    expect(priced.head.at(-1)).toBe("Revenue A$");
    expect(priced.body[0]).toEqual(["2025-07", 7272, 6102, 8442, 72721]);
  });
});

describe("rounding and the restocking what-if", () => {
  it("rounds to what a person would say", () => {
    expect(niceRound(87306.6)).toBe(87300);
    expect(niceRound(7275.55)).toBe(7300);
    expect(niceRound(732.4)).toBe(730);
    expect(niceRound(58.4)).toBe(58);
  });

  it("names the highest and lowest month if last year's stocking repeats", () => {
    const rows = [row("2025-07", 8.33), row("2025-08", 8.33), row("2026-06", 8.34)];
    rows[0].repeats = 12.8;
    rows[1].repeats = 8.0;
    rows[2].repeats = 6.4;
    expect(restockSentence(rows)).toBe("If wholesalers stock up like last year, July rises to 12.8% of the year and June drops to 6.4%. The year total stays the same.");
  });

  it("no what-if without the stocking scenario", () => {
    expect(restockSentence([row("2025-07", 8.33)])).toBeNull();
  });
});

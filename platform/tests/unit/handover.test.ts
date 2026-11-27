import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  brandRows,
  commentaryDraft,
  exportTable,
  exportTsv,
  handoverParts,
  splitRows,
  splitSentence,
  stockingFlags,
  type SplitRow,
} from "@/lib/monthly";
import type { Miss, PhasingProduct, RunStatus, Scenario } from "@/lib/contract";
import type { Res } from "@/lib/engine";

const sample = JSON.parse(
  readFileSync(join(__dirname, "../fixtures/phasing-sample.json"), "utf8"),
) as { products: PhasingProduct[] };
const phasing = sample.products[0];
const run = { id: "r", status: "completed", dataset_id: "d", forecast: [] } as RunStatus;
const rows = (overrides: Parameters<typeof splitRows>[0]["overrides"] = [], plan = 120000, scenario: Scenario | null = null, cover: "model" | "repeat" | "hold4" = "model") =>
  splitRows({ phasing, scenario, cover, plan, overrides });

describe("hand over carries no invented price", () => {
  it("leaves revenue out of the sentence until a price is entered", () => {
    const parts = handoverParts({ range: "Jan 2026 to Dec 2026", forecastTotal: 106098, total: 106100, price: null, planEdited: false });
    const text = parts.map((p) => ("t" in p ? p.t : p.n)).join("");
    expect(text).toBe("Jan 2026 to Dec 2026: 106,098 units forecast.");
  });
  it("names the forecast total as the base until Alex edits the plan", () => {
    const text = (planEdited: boolean) =>
      handoverParts({ range: "2026", forecastTotal: 1000, total: 1000, price: 250, planEdited })
        .map((p) => ("t" in p ? p.t : p.n))
        .join("");
    expect(text(false)).toBe("2026: 1,000 units forecast. At the forecast total and an assumed A$250.00 a unit, that is A$250,000.");
    expect(text(true)).toBe("2026: 1,000 units forecast. At the plan and an assumed A$250.00 a unit, that is A$250,000.");
  });
  it("drops the revenue column from the table and the copy when there is no price", () => {
    const withPrice = exportTable({ rows: rows(), run, model: "flow_damped", product: "BRAND-A", price: 100, showUnits: true });
    expect(withPrice.head.at(-1)).toMatch(/^Revenue/);
    const without = exportTable({ rows: rows(), run, model: "flow_damped", product: "BRAND-A", price: null, showUnits: true });
    expect(without.head.join("|")).not.toMatch(/Revenue/);
    expect(exportTsv({ rows: rows(), run, model: "flow_damped", product: "BRAND-A", price: null, showUnits: true }).split("\n")[0]).not.toMatch(/Revenue/);
  });
  it("hides units at plan until Alex edits the plan", () => {
    const t = exportTable({ rows: rows(), run, model: "flow_damped", product: "BRAND-A", price: null, showUnits: false });
    expect(t.head).toEqual(["Month", "Orders forecast", "Low (80%)", "High (80%)", "Share %"]);
  });
});

describe("overrides in the table", () => {
  const phased = JSON.parse(JSON.stringify(phasing)) as PhasingProduct;
  phased.months[11] = { ...phased.months[11], percent: 9.5, override: { id: "o", product: "BRAND-A", month: "2026-12", share: 9.5, reason: "promo", by: "Alex" }, engine_share: 8.3, engine_units: 8800 };
  const rs = splitRows({ phasing: phased, scenario: null, cover: "model", plan: 120000, overrides: [] });
  const bandRun = {
    id: "r", status: "completed", dataset_id: "d",
    forecast: phased.months.map((m) => ({ product: "BRAND-A", model: phasing.model, date: m.date, predicted: m.forecast, lower: 100, upper: 200 })),
  } as RunStatus;
  it("marks the 80% range of an overridden month as override", () => {
    const t = exportTable({ rows: rs, run: bandRun, model: phasing.model, product: "BRAND-A", price: null, showUnits: true });
    expect(t.body[11].slice(2, 4)).toEqual(["override", "override"]);
    expect(t.body[0].slice(2, 4)).toEqual([100, 200]);
  });
  it("keeps the engine's own share next to Alex's", () => {
    expect(rs[11]).toMatchObject({ active: 9.5, engineShare: 8.3 });
    expect(rs[0].engineShare).toBe(rs[0].share);
  });
});

describe("what-ifs stay out of hand over", () => {
  const scenario: Scenario = {
    run_id: "r", frequency: "monthly", assumptions: [], notices: [],
    products: [{ product: "BRAND-A", months: phasing.months.map((m, i) => ({ date: m.date, base_forecast: 1, scenario_forecast: 1, base_percent: i === 0 ? 7 : 8.5, scenario_percent: 8.33 })) }],
  };
  it("shows what-if shares on screen only when asked for them", () => {
    expect(rows([], 120000, scenario, "repeat")[0].active).toBe(7);
    expect(rows([], 120000, scenario, "model")[0].active).toBe(rows()[0].share);
  });
  it("leaves the what-if sentence out of the commentary text", () => {
    const rs = rows([], 120000, scenario);
    const withWhatIf = splitSentence(rs, "2026", { hasScenario: true, recommended: false, whatIf: true }).text;
    const without = splitSentence(rs, "2026", { hasScenario: true, recommended: false, whatIf: false }).text;
    expect(withWhatIf).toMatch(/repeat last year's stocking/);
    expect(without).not.toMatch(/repeat last year's stocking|what-if/i);
  });
  it("leads with the last-year what-if when the served split is flat", () => {
    const flat: SplitRow[] = rows([], 120000, scenario).map((r) => ({ ...r, share: 8.33 }));
    const text = splitSentence(flat, "2026", { hasScenario: true, recommended: false, whatIf: true }).text;
    expect(text.startsWith("If wholesalers repeat last year's stocking (an assumption)")).toBe(true);
    expect(text).toMatch(/The current forecast split has no monthly pattern: 8\.33% a month\.$/);
  });
});

describe("commentary draft", () => {
  const input = { product: "BRAND-A", asOf: "2025-07", missText: "July orders were 5,200 above the 3-month average.", missNotes: ["Stock is estimated from days on hand and pharmacy sales, not measured.", "Unexplained is what remains after demand and stock."] };
  it("drops the engine's unexplained note and keeps the other notes", () => {
    const text = commentaryDraft(input);
    expect(text).not.toMatch(/Unexplained/);
    expect(text).toMatch(/Stock is estimated/);
  });
  it("follows its inputs: a new first sentence changes the draft", () => {
    expect(commentaryDraft({ ...input, missText: "Other." })).toMatch(/Other\./);
  });
});

describe("brand table", () => {
  const ok = (actual: number, forecast: number): Res<Miss> => ({ state: "ok", data: { actual_orders: actual, forecast } as Miss });
  const miss: Record<string, Res<Miss>> = {};
  const products = Array.from({ length: 12 }, (_, i) => `B${i}`);
  products.forEach((p, i) => (miss[p] = i < 10 ? ok(1000 - i * 10, 900) : ok(0, 0)));
  it("caps the list and collapses brands with no orders", () => {
    const r = brandRows(products, miss, "B0", false);
    expect(r.shown).toHaveLength(8);
    expect(r.quiet).toEqual(["B10", "B11"]);
    expect(r.moreCount).toBe(2);
  });
  it("shows every active brand on request", () => {
    expect(brandRows(products, miss, "B0", true).shown).toHaveLength(10);
  });
  it("keeps the selected brand visible even when it is below the cap", () => {
    const r = brandRows(products, miss, "B9", false);
    expect(r.shown.map((x) => x.product)).toContain("B9");
    expect(r.shown).toHaveLength(8);
  });
});

describe("stocking flags unchanged by the rewrite", () => {
  it("keeps returning nothing with no pharmacy data", () => {
    expect(stockingFlags([{ month: "2025-01", known: true, orders: 5, pharmacy: null, doh: null, stock: null, isNew: false, source: "miss" }], 20)).toEqual([]);
  });
});

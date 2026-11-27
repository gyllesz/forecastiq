// The approved trimmed design (forecastiq-listing/docs/trimmed-app-2026-10-20): its wording and
// numbers, from pure functions so each sentence is checked here.
import { describe, expect, it } from "vitest";
import { brandName, productName } from "@/lib/names";
import { filesStatus, type Classified } from "@/lib/upload";
import {
  financeChange,
  forecastOpening,
  historyLine,
  howWorkedOut,
  reportHeadline,
  reportHeadlineNote,
  reportSummary,
  restockSentence,
  shareOfYear,
  snapshotSentence,
  VERDICT_LABEL,
  type BrandFacts,
} from "@/lib/simple";
import {
  applyEvents,
  changedNote,
  factorEffects,
  factorMark,
  factorSentence,
  factorSummary,
  paybackSentence,
  productMonthTable,
  removedStatus,
  switchLabel,
  type AnalystEvent,
} from "@/lib/events";
import type { PlanRow } from "@/lib/simple";
import type { SplitRow } from "@/lib/monthly";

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

const MONTHS = ["2025-07", "2025-08", "2025-09", "2025-10", "2025-11", "2025-12", "2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06"];
const UNITS = [8360, 9632, 10626, 6179, 11684, 9771, 5398, 10230, 9172, 8413, 9279, 8156];
const plan: PlanRow[] = MONTHS.map((month, i) => ({ month, units: UNITS[i], share: 0, low: UNITS[i] * 0.7, high: UNITS[i] * 1.3, revenue: null, overridden: false }));
const eofy: AnalystEvent = { id: "e1", month: "2026-06", name: "End of financial year", percent: 10, reason: "Wholesalers buy ahead of 30 June.", enabled: true, payback: 1 };
const promo: AnalystEvent = { id: "e2", month: "2025-09", name: "Pharmacy promotion", percent: 10, reason: "Brand team", enabled: true, payback: 1 };

describe("names: words, not database keys (A 7)", () => {
  it("brand keys read as names", () => {
    expect(brandName("BRAND-A")).toBe("Brand A");
    expect(brandName("BRAND-F")).toBe("Brand F");
    expect(brandName("Acme")).toBe("Acme");
  });
  it("product names in plain words", () => {
    expect(productName("BRAND-A 10MG TABLET X28")).toBe("Brand A 10 mg tablet, 28");
    expect(productName("BRAND-B PEN 1ML X4")).toBe("Brand B pen 1 mL, 4");
    expect(productName("BRAND-F INHALER 100 DOSE")).toBe("Brand F inhaler 100 dose");
  });
});

describe("upload: one status sentence under the list (A 10, row note removed)", () => {
  const file = (kind: Classified["kind"], lastMonth: string) => ({ kind, name: `${kind}.xlsx`, lastMonth, sha256: "x", data: {} }) as unknown as Classified;
  it("green when every file runs to the same month", () => {
    expect(filesStatus([file("orders", "2025-06"), file("sales", "2025-06"), file("stock", "2025-06")])).toEqual({ text: "All three files run to Jun 2025.", tone: "good" });
  });
  it("coral when a file ends early, naming it in the sentence", () => {
    expect(filesStatus([file("orders", "2025-06"), file("sales", "2025-05"), file("stock", "2025-06")])).toEqual({
      text: "Pharmacy sales end May 2025, the others run to Jun 2025.",
      tone: "warn",
    });
  });
  it("one other file: singular", () => {
    expect(filesStatus([file("orders", "2025-06"), file("stock", "2025-05")])?.text).toBe("Wholesaler stock ends May 2025, the other runs to Jun 2025.");
  });
  it("nothing before a file is read", () => {
    expect(filesStatus([])).toBeNull();
  });
});

describe("snapshot: every number carries its unit (A 17, A 18, A 21)", () => {
  it("pharmacy units and usual days", () => {
    expect(snapshotSentence(A_JUNE).text).toBe(
      "June orders fell 65% to 3,487 units, but pharmacies still sold 9,929 units. Wholesalers ran stock down to 13.8 days, against a usual 32.7 days. Demand did not drop.",
    );
  });
  it("verdict labels", () => {
    expect(VERDICT_LABEL).toEqual({ using: "Running stock down", stocking: "Stocking up", real: "Real demand", unknown: "Can't tell" });
  });
});

describe("plan: How was this worked out? (A 22, A 24)", () => {
  const phasing = {
    product: "BRAND-A",
    model: "theta",
    recommended_method: {
      status: "tested",
      order_method: { id: "theta", name: "x", sentence: "Blends the long-run trend.", error: 19.822, baseline_error: 24.242, baseline: "3-month average", evidence: "" },
      split_method: { id: "sf_mstl", name: "y", sentence: "Separates the yearly pattern.", error: 16, baseline_error: 18, baseline: "equal split", evidence: "" },
    },
  } as never;
  it("accuracy in plain words, no method name, no backtests", () => {
    const w = howWorkedOut(phasing, "Jan to Jun 2025");
    expect(w.accuracy).toEqual({ before: "In past tests (Jan to Jun 2025) this forecast was off by ", figure: "19.8%", after: " on average, against 24.2% for a simple 3-month average." });
    expect(w.how).toBe("It follows the long-run direction of orders and repeats each year's seasonal pattern.");
  });
  it("the 3-month fallback says what it is and claims no accuracy", () => {
    const w = howWorkedOut({ ...(phasing as object), model: "rolling_mean" } as never, "");
    expect(w.accuracy).toBeNull();
    expect(w.how).toBe("The forecast is the average of the last 3 months of orders.");
  });
  it("restock what-if reuses the stocking-up words", () => {
    const row = (month: string, repeats: number) => ({ month, repeats }) as SplitRow;
    expect(restockSentence([row("2025-07", 9.4), row("2025-08", 7.6), row("2025-09", 8)])).toBe(
      "If wholesalers stock up like last year, July rises to 9.4% of the year and August drops to 7.6%. The year total stays the same.",
    );
  });
});

describe("plan: factor card and month marks", () => {
  const rows = applyEvents(plan, [eofy], null, "2025-06");
  it("the card says only what it adds, and when", () => {
    expect(factorSentence(eofy, plan)).toBe("Adds 816 units in Jun 2026.");
    expect(factorSentence({ ...eofy, percent: -10 }, plan)).toBe("Cuts 816 units in Jun 2026.");
  });
  it("the add-factor preview names the give-back in grammatical English for 1, 2 and 3 months", () => {
    expect(paybackSentence(1, 10, 81)).toBe("The next month drops by 81 units in total.");
    expect(paybackSentence(2, 10, 81)).toBe("The next 2 months drop by 81 units in total.");
    expect(paybackSentence(3, 10, 1081)).toBe("The next 3 months drop by 1,081 units in total.");
    expect(paybackSentence(1, -10, 81)).toBe("The next month rises by 81 units in total.");
    expect(paybackSentence(2, -10, 81)).toBe("The next 2 months rise by 81 units in total.");
  });
  it("the switch is named from the factor", () => {
    expect(switchLabel(eofy)).toBe("Include end of financial year in the forecast");
  });
  it("removed status line", () => {
    expect(removedStatus(eofy)).toBe("End of financial year removed.");
  });
  it("the factor month shows its effect beside the value, named on hover", () => {
    const june = rows.find((r) => r.month === "2026-06")!;
    expect(Math.round(june.units)).toBe(8972);
    expect(factorMark(june)).toEqual({ text: "+816", title: "end of financial year" });
    expect(factorMark(rows[0])).toBeNull();
  });
  it("a month that gives units back is marked with a minus sign", () => {
    const r = applyEvents(plan, [promo], null, "2025-06");
    expect(factorMark(r[3])).toEqual({ text: "−1,063", title: "given back, pharmacy promotion" });
  });
  it("an overridden month says what it was", () => {
    expect(changedNote(9771)).toBe("changed, from 9,771");
  });
});

describe("report: headline, its note and the factor clause (A 47)", () => {
  it("headline with and without revenue", () => {
    expect(reportHeadline(107716, 9505903)).toBe("Next 12 months: 107,716 units, A$9,505,903.");
    expect(reportHeadline(106900, null)).toBe("Next 12 months: 106,900 units.");
  });
  it("note: price basis and the year-end effect", () => {
    const effects = factorEffects(applyEvents(plan, [eofy], null, "2025-06"), [eofy]);
    expect(reportHeadlineNote(true, effects)).toEqual({ price: "At the entered product prices.", factors: "Includes end of financial year, +816 units." });
    expect(reportHeadlineNote(false, [])).toEqual({ price: "", factors: "" });
  });
  it("factor clause names the month, the units and where they come back", () => {
    const rows = applyEvents(plan, [eofy], null, "2025-06");
    expect(factorSummary(rows, [eofy])).toBe("June 2026 includes the end of financial year (+816 units); they come out of July 2026, which this forecast doesn't cover.");
    const inside = applyEvents(plan, [promo], null, "2025-06");
    expect(factorSummary(inside, [promo])).toBe("September 2025 includes the pharmacy promotion (+1,063 units); they come out of October 2025 (−1,063 units).");
  });
  it("summary: approved template, names the brand", () => {
    expect(reportSummary({ facts: A_JUNE, expectRefill: true })).toBe(
      "Brand A: June orders were 3,487 units, 65% below the March to May average, while pharmacies sold 9,929 units. Wholesalers ran their stock down to 13.8 days against a usual 32.7 days, so a refill order is likely in July.",
    );
  });
  it("finance: change on last year with one decimal and a minus sign", () => {
    expect(financeChange(107304, 113162)).toBe("−5.2%");
    expect(financeChange(120000, 100000)).toBe("+20.0%");
    expect(financeChange(null, 100000)).toBe("n/a");
  });
  it("the copied text opens with the brand's name", () => {
    expect(forecastOpening("2025-06", brandName("BRAND-A"))).toBe("Brand A forecast from Jul 2025, based on actuals to Jun 2025.");
  });
  it("Excel copy: units by month and product, from the same shares", () => {
    const mix = [
      { sku: "S1", name: "BRAND-A 10MG TABLET X28", share: 0.55 },
      { sku: "S2", name: "BRAND-A 20MG TABLET X28", share: 0.45 },
    ];
    const t = productMonthTable(plan.slice(0, 2), mix);
    expect(t.head).toEqual(["Month", "Brand A 10 mg tablet, 28", "Brand A 20 mg tablet, 28", "Brand total"]);
    expect(t.body[0]).toEqual(["2025-07", 4598, 3762, 8360]);
    expect(t.body.at(-1)).toEqual(["Total", Math.round(17992 * 0.55), Math.round(17992 * 0.45), 17992]);
  });
});

describe("sheet: share beside the units, history in plain words", () => {
  it("share of the year", () => {
    expect(shareOfYear(8360, 106900)).toBe("7.8% of the year");
    expect(shareOfYear(null, 106900)).toBe("");
  });
  it("history line", () => {
    expect(historyLine({ product: "BRAND-A", month: "2025-07", before_share: 7.4, now_share: 7.8, before_units: null, now_units: null, difference_units: null, reason: "new_actuals" }, "2025-06", false)).toEqual({
      label: "After Jun 2025 actuals",
      before: "7.4%",
      now: "7.8%",
    });
  });
});

describe("class merging keeps the type ramp beside a text colour", () => {
  it("a size and a colour both survive", async () => {
    const { cn } = await import("@/lib/utils");
    expect(cn("text-title text-fine", "text-look").split(" ")).toEqual(["text-title", "text-look"]);
    expect(cn("text-lead", "text-primary-foreground").split(" ")).toEqual(["text-lead", "text-primary-foreground"]);
  });
});

describe("factor names mid-sentence", () => {
  it("lowercases a common first word, keeps names of months, days and holidays", async () => {
    const { lowerFirst } = await import("@/lib/simple");
    expect(lowerFirst("End of financial year")).toBe("end of financial year");
    expect(lowerFirst("July promotion")).toBe("July promotion");
    expect(lowerFirst("Christmas trading")).toBe("Christmas trading");
    expect(lowerFirst("EOFY")).toBe("EOFY");
  });
});

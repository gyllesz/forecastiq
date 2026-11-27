import { describe, expect, it } from "vitest";
import {
  NO_FORECAST,
  NO_STOCK,
  changeLabel,
  isInternalText,
  parseAmount,
  parseShare,
  parseUnits,
  plainDetail,
  plainEngineText,
  rewriteProblem,
  sourcesText,
} from "@/lib/rules";
import { number, signed, MINUS } from "@/lib/format";
import type { Change } from "@/lib/contract";

describe("numbers", () => {
  it("uses one minus character and never +0", () => {
    expect(number(-537.2)).toBe(`${MINUS}537`);
    expect(signed(-537)).toBe(`${MINUS}537`);
    expect(signed(0.3)).toBe("0");
    expect(signed(-0.2)).toBe("0");
    expect(signed(12)).toBe("+12");
  });
});

describe("input validation", () => {
  it("accepts a positive price or plan and strips separators", () => {
    expect(parseAmount("106,100")).toBe(106100);
    expect(parseAmount(" A$ 250.50 ")).toBe(250.5);
  });
  it("rejects empty, non-numeric, zero and negative amounts", () => {
    for (const bad of ["", "  ", "abc", "0", "-5", "NaN", "Infinity", "1e999", "12x"])
      expect(parseAmount(bad), bad).toBeNull();
  });
  it("keeps an override share between 0 and 100", () => {
    expect(parseShare("9.5")).toBe(9.5);
    expect(parseShare("0")).toBe(0);
    expect(parseShare("100")).toBe(100);
    for (const bad of ["", "-3", "150", "100.1", "x"]) expect(parseShare(bad), bad).toBeNull();
  });
  it("accepts zero or more override units", () => {
    expect(parseUnits("0")).toBe(0);
    expect(parseUnits("1,200")).toBe(1200);
    expect(parseUnits("-1")).toBeNull();
    expect(parseUnits("")).toBeNull();
  });
});

describe("engine text", () => {
  it("spells out EOFY and keeps the sentence", () => {
    expect(plainEngineText("The event calendar (public holidays by state, EOFY, Christmas) is our assumption.")).toBe(
      "The event calendar (public holidays by state, end of financial year, Christmas) is our assumption.",
    );
  });
  it("spots model ids, factor ids, run ids and file names", () => {
    expect(isInternalText("The calendar_ridge model puts it at 8,061")).toBe(true);
    expect(isInternalText("Calendar ridge adjusted forecast shows 7,498 units")).toBe(true);
    expect(isInternalText("associated with public_holidays")).toBe(true);
    expect(isInternalText("Source: run 6a52ad79-0ae4-4ae4-9b0d-6d02df7d048e")).toBe(true);
    expect(isInternalText("Wholesaler Sales - 1 Jul 24~20 July 2026.xlsx")).toBe(true);
    expect(isInternalText("calendar_ridge adjustments unavailable; inspect skips")).toBe(true);
    expect(isInternalText("July orders were 6,432 above the 3-month average.")).toBe(false);
  });
  it("falls back to local wording when the engine detail is internal", () => {
    expect(plainDetail("calendar_ridge adjustments unavailable for these products; inspect skips", NO_FORECAST)).toBe(NO_FORECAST);
    expect(plainDetail("Not enough recent orders to forecast this brand.", "x")).toBe("Not enough recent orders to forecast this brand.");
    expect(plainDetail(undefined, NO_STOCK)).toBe(NO_STOCK);
  });
  it("names source files in plain words, never by file name", () => {
    expect(
      sourcesText(["Wholesaler sales Jul 2024 to Jun 2025.xlsx", "Wholesaler SOH Jul 2024 to Jun 2025.xlsx", "Wholesaler purchases 2023 to 2025.xlsx"]),
    ).toBe("wholesaler orders, sales and stock files");
    expect(sourcesText([])).toBe("");
  });
});

describe("change log", () => {
  const base: Change = { product: "BRAND-A", month: "2025-09", before_share: 8.33, now_share: 8.2, before_units: null, now_units: null, difference_units: 130, reason: "assumption_change" };
  it("labels months that moved only because an override rescaled them", () => {
    expect(changeLabel(base, true)).toBe("Rescaled after override");
    expect(changeLabel({ ...base, reason: "override" }, true)).toBe("Override kept");
  });
  it("keeps the engine's reason when nothing is overridden", () => {
    expect(changeLabel(base, false)).toBe("Assumption change");
    expect(changeLabel({ ...base, reason: "new_actuals" }, false)).toBe("New actuals");
  });
});

describe("rewrite from numbers", () => {
  it("accepts plain wording", () => {
    expect(rewriteProblem("BRAND-A orders were 6,432 above the average.", null)).toBeNull();
  });
  it("rejects model names, factor ids and run ids", () => {
    expect(rewriteProblem("The rolling mean forecast puts it at 8,061 units", null)).toMatch(/internal/);
    expect(rewriteProblem("Public holidays are associated with +512 (public_holidays)", null)).toMatch(/internal/);
    expect(rewriteProblem("Source: run 6a52ad79-0ae4-4ae4-9b0d-6d02df7d048e", null)).toMatch(/internal/);
  });
  it("rejects a price Alex never entered", () => {
    expect(rewriteProblem("That is A$10.6m at an assumed A$100.00 a unit.", null)).toMatch(/price/);
    expect(rewriteProblem("That is A$10.6m at an assumed A$100.00 a unit.", 100)).toBeNull();
  });
  it("rejects empty text", () => {
    expect(rewriteProblem("   ", null)).toMatch(/empty/);
  });
});

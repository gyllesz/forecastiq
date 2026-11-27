import { describe, expect, it } from "vitest";
import { brandPrice, mixFor, productSplit, type MixFile } from "@/lib/mix";

// Invented: each product's share of the brand's gross orders over the 12 months to June 2025.
const FILE: MixFile = {
  basis: "test",
  brands: {
    "BRAND-A": {
      "2025-05": [{ sku: "OLD", name: "OLD", share: 1 }],
      "2025-06": [
        { sku: "SKU-A10", name: "BRAND-A 10MG TABLET X28", share: 0.6 },
        { sku: "SKU-A20", name: "BRAND-A 20MG TABLET X28", share: 0.4 },
      ],
    },
  },
};

describe("product mix", () => {
  it("uses the as-of month's mix", () => {
    expect(mixFor(FILE, "BRAND-A", "2025-06").map((r) => r.sku)).toEqual(["SKU-A10", "SKU-A20"]);
  });

  it("falls back to the latest month before the as-of month", () => {
    expect(mixFor(FILE, "BRAND-A", "2025-07").map((r) => r.sku)).toEqual(["SKU-A10", "SKU-A20"]);
  });

  it("a brand with no mix (an uploaded file) is one product named after the brand", () => {
    expect(mixFor(FILE, "UPLOADED", "2025-06")).toEqual([{ sku: "UPLOADED", name: "UPLOADED", share: 1 }]);
    expect(mixFor(null, "BRAND-A", "2025-06")).toEqual([{ sku: "BRAND-A", name: "BRAND-A", share: 1 }]);
  });

  it("brand price is the share-weighted price once every product has one", () => {
    const mix = mixFor(FILE, "BRAND-A", "2025-06");
    expect(brandPrice(mix, { "SKU-A10": 10, "SKU-A20": 20 })).toBeCloseTo(14);
  });

  it("brand price stays empty while any product has no price", () => {
    expect(brandPrice(mixFor(FILE, "BRAND-A", "2025-06"), { "SKU-A10": 10 })).toBeNull();
  });

  it("splits units by share and prices each product", () => {
    const rows = productSplit(mixFor(FILE, "BRAND-A", "2025-06"), 1000, { "SKU-A10": 10 });
    expect(rows.map((r) => [r.sku, r.units, r.revenue])).toEqual([
      ["SKU-A10", 600, 6000],
      ["SKU-A20", 400, null],
    ]);
  });
});

describe("shares that do not add up to exactly 1", () => {
  const mix = [
    { sku: "X1", name: "X1", share: 0.553 },
    { sku: "X2", name: "X2", share: 0.2984 },
    { sku: "X3", name: "X3", share: 0.1487 },
  ];
  it("still give the plan's own total and price", () => {
    expect(productSplit(mix, 106900, {}).reduce((n, r) => n + r.units, 0)).toBeCloseTo(106900, 6);
    expect(brandPrice(mix, { X1: 250, X2: 250, X3: 250 })).toBeCloseTo(250, 9);
  });
});

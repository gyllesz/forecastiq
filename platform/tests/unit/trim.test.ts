import { describe, expect, it } from "vitest";
import { forecastOpening } from "@/lib/simple";

describe("report: the copied text opens with the forecast window", () => {
  it("names the first forecast month and the last actual month from the data", () => {
    expect(forecastOpening("2025-06")).toBe("Forecast from Jul 2025, based on actuals to Jun 2025.");
    expect(forecastOpening("2025-12")).toBe("Forecast from Jan 2026, based on actuals to Dec 2025.");
    expect(forecastOpening("2025-06", "BRAND-A")).toBe("BRAND-A forecast from Jul 2025, based on actuals to Jun 2025.");
  });
});

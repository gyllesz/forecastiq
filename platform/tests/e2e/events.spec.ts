import { expect, test, type Page } from "@playwright/test";
import { noSidewaysScroll, open, RANGE, reset, tab, units, upload } from "./helpers";

test.beforeEach(async ({ page }) => {
  await reset();
  // The demo forecast starts in July 2025; fix the calendar for deterministic tests.
  await page.clock.setFixedTime(new Date(2025, 5, 15));
});

const factors = (page: Page) => page.getByTestId("external-factors");

test("every forecast month takes a factor, whatever today's date is", async ({ page }) => {
  await page.clock.setFixedTime(new Date(2026, 9, 16));
  const errors = await open(page);
  await tab(page, "Plan");
  await factors(page).getByTestId("add-factor").click();
  const month = factors(page).getByLabel("Forecast month", { exact: true });
  await expect(month).toHaveValue("2025-07");
  await expect(month.locator("option")).toHaveCount(12);
  await noSidewaysScroll(page);
  expect(errors).toEqual([]);
});

for (const mode of ["saved", "live"] as const) {
  test(`${mode}: Alex adds, copies, switches off and removes a monthly factor`, async ({ page, context, browserName }) => {
    // Saved: the engine is unreachable, so the upload goes through the saved data.
    if (mode === "saved")
      await page.route("**/engine/**", (route) =>
        route.request().url().endsWith("/engine/health") ? route.fulfill({ json: { status: "unreachable" } }) : route.abort(),
      );
    const errors = await open(page);
    if (mode === "saved") await expect(page.getByTestId("saved")).toHaveText("Saved data, read only");
    await tab(page, "Plan");
    const original = await page.getByTestId("plan-year").innerText();
    const july = units(await page.getByTestId("cell-2025-07").innerText());
    const august = units(await page.getByTestId("cell-2025-08").innerText());
    const panel = factors(page);
    await panel.getByTestId("add-factor").click();
    await panel.getByLabel("Forecast month", { exact: true }).selectOption("2025-07");
    await panel.getByLabel("External factor", { exact: true }).fill("July promotion");
    await panel.getByLabel("Expected change in orders (%)", { exact: true }).fill("-101");
    await panel.getByLabel("Note", { exact: true }).fill("Brand team expects extra orders");
    await expect(panel.getByRole("button", { name: "Add factor", exact: true })).toBeDisabled();
    await panel.getByLabel("Expected change in orders (%)", { exact: true }).fill("10");
    await panel.getByRole("button", { name: "Add factor", exact: true }).click();
    const card = page.getByTestId("event-card");
    await expect(card.getByTestId("factor-title")).toHaveText("July promotion, +10%");
    const added = Math.round(july * 0.1);
    await expect(card).toContainText(`Adds ${added.toLocaleString("en-AU")} units in Jul 2025.`);
    await expect(card).toContainText("Brand team expects extra orders");
    // July carries the factor; August gives it back; the year total holds.
    const julyUp = units(await page.getByTestId("cell-2025-07").innerText());
    expect(Math.abs(julyUp - july * 1.1)).toBeLessThanOrEqual(1);
    await expect(page.getByTestId("mark-2025-07")).toHaveText(`+${added.toLocaleString("en-AU")}`);
    await expect(page.getByTestId("mark-2025-07")).toHaveAttribute("title", "July promotion");
    await expect(page.getByTestId("mark-2025-08")).toHaveAttribute("title", "given back, July promotion");
    const augustDown = units(await page.getByTestId("cell-2025-08").innerText());
    expect(Math.abs(augustDown - (august - (julyUp - july)))).toBeLessThanOrEqual(2);
    await expect(page.getByTestId("range-2025-07")).toHaveText(RANGE);
    await expect(page.getByTestId("range-2025-08")).toHaveText(RANGE);
    expect(await page.getByTestId("plan-year").innerText()).toBe(original);
    await noSidewaysScroll(page);

    await tab(page, "Report");
    await expect(page.getByTestId("report-summary")).toContainText(
      `July 2025 includes the July promotion (+${added.toLocaleString("en-AU")} units); they come out of August 2025 (\u2212${added.toLocaleString("en-AU")} units).`,
    );
    await expect(page.getByTestId("report-headline-note")).toHaveCount(0);
    // As drawn on Report: the submitted version can be saved with a factor included (saved data is read only).
    if (mode === "live") await expect(page.getByTestId("submit")).toBeEnabled();
    else await expect(page.getByTestId("submit")).toBeDisabled();
    if (browserName === "chromium") {
      await context.grantPermissions(["clipboard-read", "clipboard-write"]);
      await page.getByTestId("copy-excel").click();
      const copied = await page.evaluate(() => navigator.clipboard.readText());
      expect(copied).toContain("Original units\tAdjusted units\tChange in units");
      expect(copied).toContain("Assumption: July promotion (+10%): Brand team expects extra orders");
      expect(copied).toContain("Payback: July promotion (Jul 2025)");
    }

    // The factor is kept in this browser for this run and brand.
    await page.reload();
    await upload(page);
    await tab(page, "Plan");
    await expect(page.getByTestId("cell-2025-08")).toHaveText(augustDown.toLocaleString("en-AU"));
    await page.getByTestId("brand-select").selectOption("BRAND-B");
    await expect(page.getByTestId("event-card")).toHaveCount(0);
    await page.getByTestId("brand-select").selectOption("BRAND-A");
    await expect(page.getByTestId("event-card")).toHaveCount(1);
    const toggle = page.getByTestId("event-card").getByRole("switch", { name: "Include July promotion in the forecast" });
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await expect(page.getByTestId("mark-2025-08")).toHaveCount(0);
    await expect(page.getByTestId("cell-2025-08")).toHaveText(august.toLocaleString("en-AU"));
    await toggle.click();
    await expect(page.getByTestId("cell-2025-08")).toHaveText(augustDown.toLocaleString("en-AU"));
    await page.getByRole("button", { name: "Remove July promotion", exact: true }).click();
    await expect(page.getByTestId("mark-2025-08")).toHaveCount(0);
    await expect(page.getByTestId("plan-year")).toHaveText(original);
    await expect(page.getByTestId("event-card")).toHaveCount(0);
    await expect(page.getByTestId("factor-removed")).toContainText("July promotion removed.");
    expect(errors.filter((e) => mode === "live" || !/Failed to load resource/.test(e))).toEqual([]);
  });
}

test("a submitted version keeps its factors: later changes compare with the factor included", async ({ page }) => {
  const errors = await open(page);
  await tab(page, "Plan");
  const panel = factors(page);
  await panel.getByTestId("add-factor").click();
  await panel.getByLabel("Forecast month", { exact: true }).selectOption("2026-06");
  await panel.getByLabel("External factor", { exact: true }).fill("End of financial year");
  await panel.getByLabel("Expected change in orders (%)", { exact: true }).fill("10");
  await panel.getByLabel("Note", { exact: true }).fill("Wholesalers buy ahead of 30 June.");
  await panel.getByRole("button", { name: "Add factor", exact: true }).click();
  await expect(page.getByTestId("cell-2026-06")).toHaveText("8,972");
  await tab(page, "Report");
  await page.getByTestId("submit").click();
  await expect(page.getByTestId("submit")).toHaveText("Submitted");

  // Saved as seen: after a reload nothing differs from the submitted version.
  await page.reload();
  await upload(page);
  await tab(page, "Plan");
  await expect(page.getByTestId("cell-2026-06")).toHaveText("8,972");
  await page.getByTestId("cell-2026-06").click();
  await expect(page.getByTestId("cell-panel")).toBeVisible();
  await expect(page.getByTestId("history")).toHaveCount(0);
  await page.keyboard.press("Escape");

  // Switching the factor off is a change against the submitted version.
  await page.getByTestId("event-card").getByRole("switch", { name: "Include end of financial year in the forecast" }).click();
  await expect(page.getByTestId("cell-2026-06")).toHaveText("8,156");
  await page.getByTestId("cell-2026-06").click();
  await expect(page.getByTestId("history")).toContainText("Assumption change: 8.4% → 7.6% of the year");
  await page.keyboard.press("Escape");
  await tab(page, "Report");
  await expect(page.getByTestId("submit")).toHaveText("Submitted");
  await expect(page.getByTestId("report-headline")).toHaveText("Next 12 months: 106,900 units.");
  await noSidewaysScroll(page);
  expect(errors).toEqual([]);
});

import { expect, test } from "@playwright/test";
import { JUNE_SENTENCE, LONG_DASH, noSidewaysScroll, open, RANGE, reset, setAllPrices, tab, UPLOADS, watch } from "./helpers";

test.beforeEach(async () => reset());

test("Upload comes first, with one action; the other steps wait for data", async ({ page }) => {
  const errors = watch(page);
  await page.goto("/");
  const nav = page.locator("nav[aria-label=Steps]");
  await expect(nav.getByRole("button")).toHaveText(["Upload", "Snapshot", "Plan", "Report"]);
  await expect(page.getByTestId("upload-files")).toHaveText(/^Upload this month.s files$/, { timeout: 60000 });
  // One main action, plus sample files for a visitor who has none.
  await expect(page.locator("main").getByRole("button")).toHaveText([/^Upload this month.s files$/, "Use sample files"]);
  await expect(page.getByTestId("as-of")).toHaveCount(0);
  for (const name of ["Snapshot", "Plan", "Report"]) await expect(nav.getByRole("button", { name })).toBeDisabled();
  await noSidewaysScroll(page);
  expect(errors).toEqual([]);
});

test("a visitor with no files: Use sample files lists the three files and builds the forecast", async ({ page }) => {
  const errors = watch(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Use sample files" }).click({ timeout: 60000 });
  await expect(page.getByTestId("file-list").locator("li")).toHaveCount(3);
  await expect(page.getByTestId("snapshot-sentence")).toHaveText(JUNE_SENTENCE, { timeout: 60000 });
  expect(errors).toEqual([]);
});

test("the file list says once how far the files run, then the forecast builds by itself", async ({ page }) => {
  const errors = watch(page);
  await page.goto("/");
  await page.getByTestId("upload-files").waitFor({ timeout: 60000 });
  await page.getByTestId("file-input").setInputFiles(UPLOADS.filter((f) => !f.endsWith("wholesaler-stock.xlsx")));
  await expect(page.getByTestId("file-list").locator("li")).toHaveText([/^Orders\s*orders\.xlsx\s*×$/, /^Pharmacy sales\s*pharmacy-sales\.xlsx\s*×$/]);
  await expect(page.getByTestId("files-end")).toHaveText("Both files run to Jun 2025.");
  await expect(page.getByTestId("file-list")).not.toContainText("to Jun");
  await expect(page.getByTestId("still-needed")).toHaveText("Still needed: wholesaler stock.");
  await page.getByTestId("file-input").setInputFiles(UPLOADS.filter((f) => f.endsWith("wholesaler-stock.xlsx")));
  await expect(page.getByTestId("snapshot-sentence")).toHaveText(JUNE_SENTENCE, { timeout: 60000 });
  expect(errors).toEqual([]);
});

test("Alex's month: upload, snapshot, plan with prices, change a month's forecast, report, submit", async ({ page, context, browserName }) => {
  const errors = await open(page);
  const main = page.locator("main");
  await expect(page.getByTestId("as-of")).toHaveText("Actuals to Jun 2025");
  await expect(page.getByTestId("refresh")).toHaveCount(0);
  await expect(page.locator("h1")).toHaveCount(1);
  await expect(page.locator("nav[aria-label=Steps]").getByRole("button", { name: "Snapshot" })).toHaveAttribute("aria-current", "page");

  // Snapshot: one sentence with the month's figures, the chart and every brand.
  await expect(page.getByTestId("snapshot-sentence")).toHaveText(JUNE_SENTENCE);
  await expect(page.getByTestId("tiles")).toHaveCount(0);
  await expect(page.getByTestId("orders-chart")).toBeVisible();
  await expect(page.getByRole("heading", { name: "All brands in June" })).toBeVisible();
  await expect(page.getByTestId("attention-using")).toContainText("Brand A (this brand), refill order likely in July");
  await expect(page.getByTestId("attention-stocking")).toContainText("Brand B, orders 52% over pharmacy sales");
  await expect(page.getByTestId("flag-note")).toHaveText("Flagged when orders and pharmacy sales differ by more than 15%.");
  await expect(main).not.toContainText(/holt|theta|rolling|wape|unexplained|Lilly/i);
  await expect(main).not.toContainText(LONG_DASH);
  await noSidewaysScroll(page);

  // Plan: the served forecast, a numeric range on every month, revenue once priced.
  await tab(page, "Plan");
  const table = page.getByTestId("plan-table");
  await expect(table.locator("tbody tr").first().locator("td").nth(1)).toHaveText("8,360");
  for (const row of await table.locator("tbody tr").all()) {
    const month = (await row.locator("td").first().innerText()).trim();
    if (month === "Year") continue;
    const [units, range] = await Promise.all([row.locator("td").nth(1).innerText(), row.locator("td").nth(2).innerText()]);
    expect(range, `${month} range`).toMatch(RANGE);
    const [low, high] = range.split(/[^\d,]/).map((v) => Number(v.replace(/,/g, "")));
    const u = Number(units.replace(/,/g, ""));
    expect(low <= u && u <= high, `${month}: ${units} inside ${range}`).toBe(true);
  }
  await expect(page.getByTestId("plan-year")).toHaveText("106,900");
  await expect(table).not.toContainText("Revenue");
  await expect(table).not.toContainText(/assumption|payback|changed/);
  await setAllPrices(page, "250");
  await expect(page.getByTestId("plan-year-revenue")).toHaveText("A$26,725,000");
  await expect(page.getByTestId("products")).toContainText("106,900");
  await noSidewaysScroll(page);

  // Change a month's forecast: units with a note; the range stays numeric.
  await page.getByTestId("change-month").click();
  const panel = page.getByTestId("cell-panel");
  await expect(panel).toBeVisible();
  await panel.getByTestId("cell-month").selectOption("2025-12");
  const save = panel.getByRole("button", { name: "Save", exact: true });
  await panel.getByLabel("Units", { exact: true }).fill("150000");
  await panel.getByLabel("Note", { exact: true }).fill("WHOLESALER ONE confirmed a December promotion");
  await save.click();
  await expect(page.getByTestId("override-hint")).toHaveText("Enter units from 0 to 106,900.");
  await panel.getByLabel("Units", { exact: true }).fill("10,156");
  await save.click();
  await expect(panel).toContainText("Saved.");
  await expect(panel.getByTestId("history")).toContainText("Changed to 9.5% of the year: WHOLESALER ONE confirmed a December promotion (Alex)");
  await page.keyboard.press("Escape");
  await expect(page.getByTestId("change-month")).toBeFocused();
  await expect(page.getByTestId("cell-2025-12")).toHaveText("10,156");
  await expect(page.getByTestId("range-2025-12")).toHaveText(RANGE);
  const year = await page.getByTestId("plan-year").innerText();

  // Report: the Snapshot's sentence, the same year total, copy and submit.
  await tab(page, "Report");
  await expect(page.getByRole("heading", { name: "June 2025 summary" })).toBeVisible();
  await expect(page.getByTestId("report-summary")).toHaveText(
    "Brand A: June orders were 3,487 units, 65% below the March to May average, while pharmacies sold 9,929 units. Wholesalers ran their stock down to 13.8 days against a usual 32.7 days, so a refill order is likely in July.",
  );
  await expect(page.getByTestId("report-headline")).toContainText(`Next 12 months: ${year} units, A$`);
  await expect(page.getByTestId("for-supply")).toContainText(/Jun 2025 actual\s*3,487 units/);
  await expect(page.getByTestId("outlook-so-far")).toContainText("51,052 units");
  await expect(page.getByTestId("outlook-last-year")).toContainText("114,049 units");
  await expect(page.getByTestId("refill-note")).toHaveText("likely high, refill after stock run-down");
  await expect(page.getByTestId("download-csv")).toHaveCount(0);
  await expect(page.getByTestId("rewrite")).toHaveCount(0);
  await expect(main).not.toContainText("Ready for leadership");
  await expect(main).not.toContainText(LONG_DASH);
  if (browserName === "chromium") {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.getByTestId("copy-excel").click();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied.split("\n")[0]).toBe("Brand A forecast from Jul 2025, based on actuals to Jun 2025.");
    expect(copied.split("\n")[2]).toBe(await page.getByTestId("report-summary").innerText());
    expect(copied).toContain("Month\tUnits\tLow (80%)\tHigh (80%)\tRevenue A$");
    expect(copied).not.toMatch(/holt|theta|rolling|[0-9a-f]{8}-[0-9a-f]{4}-/);
    expect(copied).not.toMatch(LONG_DASH);
  }
  await page.getByTestId("submit").click();
  await expect(page.getByTestId("submit")).toHaveText("Submitted");
  await expect(page.getByTestId("submit")).toBeDisabled();
  await expect(page.getByTestId("submitted-note")).toContainText("Submitted at");
  await noSidewaysScroll(page);
  expect(errors, `console errors in ${browserName}`).toEqual([]);
});

test("a brand name in the brands panel switches the page to that brand", async ({ page }) => {
  const errors = await open(page);
  await page.getByTestId("brand-link-BRAND-B").click();
  await expect(page.getByTestId("brand-select")).toHaveValue("BRAND-B");
  await expect(page.getByTestId("snapshot-sentence")).toContainText("Orders ran ahead of demand.");
  await expect(page.getByTestId("attention-stocking")).toContainText("Brand B (this brand)");
  await page.getByTestId("brand-link-BRAND-A").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("brand-select")).toHaveValue("BRAND-A");
  expect(errors).toEqual([]);
});

test("step tabs are thumb-sized on a phone", async ({ page }, info) => {
  test.skip((info.project.use.viewport?.width ?? 1440) > 500, "phone layout only");
  await open(page);
  const buttons = page.locator("nav[aria-label=Steps]").getByRole("button");
  await expect(buttons).toHaveCount(4);
  for (const b of await buttons.all()) {
    const box = (await b.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
});

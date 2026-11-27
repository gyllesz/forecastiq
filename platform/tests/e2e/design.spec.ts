// The approved trimmed design (forecastiq-listing/docs/trimmed-app-2026-10-20, approved 20 Oct 2026):
// each screen as drawn, at 1440 and 393 px.
import { expect, test, type Page } from "@playwright/test";
import { noSidewaysScroll, open, reset, setAllPrices, SKUS, tab, units, UPLOADS, watch } from "./helpers";

test.beforeEach(async () => reset());

const phone = (page: Page) => (page.viewportSize()?.width ?? 1440) < 600;
const INK_FILL = "rgb(232, 237, 242)";

async function noMonospace(page: Page) {
  const mono = await page.evaluate(() =>
    [...document.querySelectorAll("body *")].filter((el) => /mono/i.test(getComputedStyle(el).fontFamily) && (el.textContent ?? "").trim()).map((el) => el.tagName),
  );
  expect(mono).toEqual([]);
}

/** Desktop: the Upload panel sits in the middle of the page content. Phone: it fills the content width. */
async function uploadPlaced(page: Page) {
  const [panel, main] = await Promise.all([page.getByTestId("upload-step").boundingBox(), page.locator("main").evaluate((m) => {
    const r = m.getBoundingClientRect();
    const cs = getComputedStyle(m);
    return { x: r.x + parseFloat(cs.paddingLeft), width: r.width - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight) };
  })]);
  if (phone(page)) expect(Math.abs(panel!.width - main.width)).toBeLessThanOrEqual(1);
  else {
    expect(panel!.width).toBeLessThanOrEqual(641);
    expect(Math.abs(panel!.x + panel!.width / 2 - (main.x + main.width / 2))).toBeLessThanOrEqual(3);
  }
}

test("Upload: ink primary, per-file reading, one status sentence, top-bar busy text", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  const errors = watch(page);
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/engine/datasets/lilly", async (route) => {
    await held;
    await route.continue();
  });
  await page.goto("/");
  const button = page.getByTestId("upload-files");
  await expect(button).toBeVisible({ timeout: 60000 });
  await expect(button).toHaveCSS("background-color", INK_FILL);
  await uploadPlaced(page);
  await page.getByTestId("file-input").setInputFiles(UPLOADS);
  const status = page.getByTestId("files-end");
  await expect(status).toHaveText("All three files run to Jun 2025.");
  await uploadPlaced(page);
  await expect(status).toHaveCSS("font-size", "17px");
  await expect(page.getByTestId("file-ends")).toHaveCount(0);
  await expect(page.getByTestId("upload-busy")).toHaveCount(0);
  await expect(page.getByTestId("busy")).toHaveText(/^Forecasting(, \d+ s)?$/);
  // As drawn while the forecast builds: the button stays ink and each file keeps its remove button.
  await expect(button).toHaveCSS("background-color", INK_FILL);
  await expect(page.getByTestId("file-list").getByRole("button", { name: /^Remove / })).toHaveCount(3);
  for (const b of await page.getByTestId("file-list").getByRole("button").all()) await expect(b).toBeEnabled();
  await noMonospace(page);
  await noSidewaysScroll(page);
  release();
  await expect(page.getByTestId("snapshot-sentence")).toBeVisible({ timeout: 60000 });
  expect(errors).toEqual([]);
});

test("Upload: a file being read shows Reading... in place of its remove button", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("upload-files").waitFor({ timeout: 60000 });
  // Slow the browser's own file reading so the reading state can be seen.
  await page.evaluate(() => {
    const original = File.prototype.arrayBuffer;
    File.prototype.arrayBuffer = function () {
      return new Promise((r) => setTimeout(() => r(original.call(this)), 1500));
    };
  });
  await page.getByTestId("file-input").setInputFiles(UPLOADS[0]);
  const row = page.getByTestId("file-list").locator("li").first();
  await expect(row).toContainText("Reading...");
  await expect(row.getByRole("button")).toHaveCount(0);
  await uploadPlaced(page);
  await expect(page.getByTestId("busy")).toHaveText("Reading files");
  await expect(row.getByRole("button", { name: /^Remove / })).toBeVisible({ timeout: 10000 });
});

test("Upload: a file that ends early is named in the status sentence only, in coral", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("/");
  await page.getByTestId("upload-files").waitFor({ timeout: 60000 });
  const months = ["2025-04", "2025-05", "2025-06"];
  const csv = (name: string, text: string) => ({ name, mimeType: "text/csv", buffer: Buffer.from(text) });
  const orders = ["Posting Date,Document Type,Quantity,Material #,Profit Center: Short Text2", ...months.map((m) => `${m}-15,RV,-100,S1,BRAND-X`)].join("\n");
  const wide = (label: string, v: number, ms: string[]) => [`Month,,${ms.map((m) => `${m}-28`).join(",")}`, `Brand,Material,${ms.map(() => label).join(",")}`, `BRAND-X,S1,${ms.map(() => v).join(",")}`].join("\n");
  await page.route("**/engine/datasets/lilly", () => new Promise(() => undefined));
  await page.getByTestId("file-input").setInputFiles([csv("o.csv", orders), csv("s.csv", wide("Sales units", 90, months.slice(0, 2))), csv("k.csv", wide("Stock days", 20, months))]);
  const status = page.getByTestId("files-end");
  await expect(status).toHaveText("Pharmacy sales end May 2025, the others run to Jun 2025.");
  await expect(status).toHaveCSS("color", "rgb(242, 131, 107)");
  await expect(page.getByTestId("file-list")).not.toContainText("Ends May");
  await uploadPlaced(page);
});

test("Snapshot: names in words, one line per brand, units on the axis", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  const errors = await open(page);
  await expect(page.getByTestId("snapshot-sentence")).toHaveText(
    "June orders fell 65% to 3,487 units, but pharmacies still sold 9,929 units. Wholesalers ran stock down to 13.8 days, against a usual 32.7 days. Demand did not drop.",
  );
  const using = page.getByTestId("attention-using");
  await expect(using.locator("b")).toHaveText("Running stock down");
  await expect(using.locator("li")).toHaveText([
    "Brand A (this brand), refill order likely in July",
    "Brand D, orders 22% under pharmacy sales",
    "Brand E, orders 24% under pharmacy sales",
  ]);
  await expect(page.getByTestId("attention-real").locator("li")).toHaveText(["Brand C", "Brand F"]);
  await expect(page.getByTestId("brand-select").locator("option:checked")).toHaveText("Brand A");
  // One "Units" label above the tick column covers the axis; the ticks are plain numbers.
  const chart = page.getByTestId("orders-chart");
  await expect(chart.locator(".recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value")).toHaveText(["0", "5k", "10k", "15k"]);
  const label = page.getByTestId("chart-unit");
  await expect(label).toHaveText("Units");
  await expect(label).toHaveCSS("fill", "rgb(154, 166, 179)");
  const geo = await page.evaluate(() => {
    const box = (el: Element) => el.getBoundingClientRect();
    const ticks = [...document.querySelectorAll("[data-testid=orders-chart] .recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value")].map(box);
    const lines = [...document.querySelectorAll("[data-testid=orders-chart] .recharts-cartesian-grid-horizontal line")].map(box);
    const legend = document.querySelector("[data-testid=chart-keys]")!;
    return { label: box(document.querySelector("[data-testid=chart-unit]")!), tickLeft: Math.min(...ticks.map((t) => t.left)), gridTop: Math.min(...lines.map((l) => l.top)), legendBottom: box(legend).bottom };
  });
  expect(Math.abs(geo.label.left - geo.tickLeft)).toBeLessThanOrEqual(2);
  expect(geo.label.bottom).toBeLessThanOrEqual(geo.gridTop);
  expect(geo.label.top).toBeGreaterThanOrEqual(geo.legendBottom);
  if (phone(page)) {
    await expect(page.getByTestId("tapline")).toHaveText("Jun: orders 3,487 units, pharmacy sales 9,929 units");
  } else await expect(page.getByTestId("tapline")).toBeHidden();
  await expect(page.locator("main")).not.toContainText("BRAND-");
  await noMonospace(page);
  await noSidewaysScroll(page);
  expect(errors).toEqual([]);
});

test("Plan: picker row with the main action, the month table, By product, one disclosure", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  const errors = await open(page);
  await tab(page, "Plan");
  await expect(page.getByTestId("plan-headline")).toHaveCount(0);
  const table = page.getByTestId("plan-table");
  await expect(table.locator("th")).toHaveText(["Month", "Forecast, units", "Likely range, units"]);
  const change = page.getByTestId("change-month");
  await expect(change).toHaveText("Change a month's forecast");
  await expect(change).toHaveCSS("background-color", INK_FILL);
  const [btn, tbl, picker] = await Promise.all([change.boundingBox(), table.boundingBox(), page.getByTestId("brand-select").boundingBox()]);
  if (phone(page)) {
    expect(btn!.y).toBeGreaterThan(picker!.y + picker!.height - 1);
    expect(btn!.y + btn!.height).toBeLessThan(tbl!.y);
    expect(Math.abs(btn!.width - tbl!.width)).toBeLessThanOrEqual(40);
  } else {
    expect(Math.abs(btn!.y + btn!.height / 2 - (picker!.y + picker!.height / 2))).toBeLessThanOrEqual(6);
    const panel = (await page.getByTestId("plan-panel").boundingBox())!;
    expect(Math.abs(btn!.x + btn!.width - (panel.x + panel.width))).toBeLessThanOrEqual(2);
  }
  await expect(page.getByTestId("cell-2025-07")).toHaveAccessibleName("Jul 2025: 8,360 units, change this month's forecast");
  await expect(page.getByTestId("plan-year")).toHaveText("106,900");
  const products = page.getByTestId("products");
  await expect(products.getByRole("heading", { name: "By product" })).toBeVisible();
  await expect(products).toContainText("Brand A 10 mg tablet, 28");
  await expect(page.locator(`#price-${SKUS[0]}`)).toHaveAttribute("placeholder", "A$ per unit");
  await expect(page.getByTestId("restock")).toHaveCount(0);
  await expect(page.getByTestId("worked-out")).toHaveCount(0);
  const how = page.getByTestId("how");
  await how.locator("summary").click();
  await expect(how).toContainText("In past tests (Jan to Jun 2025) this forecast was off by 19.8% on average, against 24.2% for a simple 3-month average.");
  await expect(how).toContainText("It follows the long-run direction of orders and repeats each year's seasonal pattern.");
  await expect(how).toContainText(/If wholesalers stock up like last year, \w+ rises to [\d.]+% of the year and \w+ drops to [\d.]+%\. The year total stays the same\./);
  await setAllPrices(page, "100");
  await expect(page.getByTestId("plan-year-revenue")).toHaveText("A$10,690,000");
  if (!phone(page)) await expect(products.locator("th")).toHaveText(["Product", "Share, %", "Units", "Price, A$", "Revenue, A$"]);
  await noMonospace(page);
  await noSidewaysScroll(page);
  expect(errors).toEqual([]);
});

async function addEofy(page: Page) {
  const panel = page.getByTestId("external-factors");
  await panel.getByTestId("add-factor").click();
  await panel.getByLabel("Forecast month", { exact: true }).selectOption("2026-06");
  await panel.getByLabel("External factor", { exact: true }).fill("End of financial year");
  await panel.getByLabel("Expected change in orders (%)", { exact: true }).fill("10");
  await panel.getByLabel("Note", { exact: true }).fill("Wholesalers buy ahead of 30 June.");
  await panel.getByRole("button", { name: "Add factor", exact: true }).click();
}

test("Plan: a factor card, its month marked in violet, removed with Undo", async ({ page }) => {
  await page.clock.setFixedTime(new Date(2025, 5, 15));
  const errors = await open(page);
  await tab(page, "Plan");
  await addEofy(page);
  const card = page.getByTestId("event-card");
  await expect(card.getByTestId("factor-title")).toHaveText("End of financial year, +10%");
  await expect(card.getByRole("switch", { name: "Include end of financial year in the forecast" })).toHaveAttribute("aria-checked", "true");
  await expect(card).not.toContainText("Included");
  await expect(card.locator("p")).toHaveText(["Adds 816 units in Jun 2026.", "Wholesalers buy ahead of 30 June."]);
  await expect(page.getByTestId("cell-2026-06")).toHaveText("8,972");
  await expect(page.getByTestId("mark-2026-06")).toHaveText("+816");
  await expect(page.getByTestId("mark-2026-06")).toHaveAttribute("title", "end of financial year");
  await expect(page.getByTestId("range-2026-06")).toHaveText("5,770–10,543");
  await expect(page.getByTestId("plan-year")).toHaveText("107,716");

  await card.getByRole("button", { name: "Remove end of financial year", exact: true }).click();
  await expect(card).toHaveCount(0);
  const undoLine = page.getByTestId("factor-removed");
  await expect(undoLine).toContainText("End of financial year removed.");
  await expect(page.getByTestId("cell-2026-06")).toHaveText("8,156");
  await expect(page.getByTestId("plan-year")).toHaveText("106,900");
  await undoLine.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByTestId("event-card")).toHaveCount(1);
  await expect(page.getByTestId("plan-year")).toHaveText("107,716");
  await noSidewaysScroll(page);
  expect(errors).toEqual([]);
});

test("Plan: the change sheet, brand as text, units with the share beside, one Save", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  const errors = await open(page);
  await tab(page, "Plan");
  await page.getByTestId("change-month").click();
  const sheet = page.getByTestId("cell-panel");
  await expect(sheet.getByTestId("sheet-brand")).toHaveText("Brand A");
  await expect(sheet.getByRole("heading", { name: "Change a month's forecast" })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Close" })).toBeVisible();
  const unitsBox = sheet.getByLabel("Units", { exact: true });
  await expect(unitsBox).toHaveValue("8,360");
  await expect(sheet.getByTestId("share-of-year")).toHaveText("7.8% of the year");
  expect(Math.round((await unitsBox.boundingBox())!.width)).toBe(170);
  await expect(sheet).toContainText("Other months shift so the year total stays the same.");
  await expect(sheet.getByRole("button", { name: /Share|Units/ })).toHaveCount(0);
  // Nothing to save yet: Save waits, in the disabled style (no fill colour, readable label).
  await expect(sheet.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  await unitsBox.fill("10690");
  await expect(sheet.getByTestId("share-of-year")).toHaveText("10.0% of the year");
  await sheet.getByLabel("Note", { exact: true }).fill("WHOLESALER ONE shifts its July order into August.");
  await expect(sheet.getByRole("button", { name: "Save", exact: true })).toHaveCSS("background-color", INK_FILL);
  await sheet.getByRole("button", { name: "Save", exact: true }).click();
  await expect(sheet).toContainText("Saved.");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId("change-month")).toBeFocused();
  await expect(page.getByTestId("cell-2025-07")).toHaveText("10,690");
  await expect(page.getByTestId("changed-2025-07")).toHaveText("changed, from 8,360");
  // The change moves units between months; the year holds exactly, on Plan, By product and Report.
  await expect(page.getByTestId("plan-year")).toHaveText("106,900");
  await expect(page.getByTestId("products").locator("tr.total")).toContainText("106,900");
  const months = await page.locator('[data-testid^="cell-20"]').allInnerTexts();
  expect(months.reduce((n, t) => n + units(t), 0)).toBe(106900);
  await tab(page, "Report");
  await expect(page.getByTestId("report-headline")).toHaveText("Next 12 months: 106,900 units.");
  await noSidewaysScroll(page);
  expect(errors).toEqual([]);
});

test("Report: headline, approved summary, finance and supply lists, the Excel line", async ({ page, context, browserName }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.clock.setFixedTime(new Date(2025, 5, 15));
  const errors = await open(page);
  await tab(page, "Report");
  await expect(page.getByTestId("report-headline")).toHaveText("Next 12 months: 106,900 units.");
  await expect(page.getByTestId("report-summary")).toHaveText(
    "Brand A: June orders were 3,487 units, 65% below the March to May average, while pharmacies sold 9,929 units. Wholesalers ran their stock down to 13.8 days against a usual 32.7 days, so a refill order is likely in July.",
  );
  const finance = page.getByTestId("for-finance");
  await expect(finance.locator("dt")).toHaveText(["2024 total", "2025 so far, Jan to Jun", "Rest of 2025, Jul to Dec", "2025 expected", "Change on 2024"]);
  await expect(finance.locator("dd").nth(1)).toHaveText("51,052 units");
  await expect(finance.locator("dd").last()).toHaveText(/^[+−]\d+\.\d%$/);
  const supply = page.getByTestId("for-supply");
  await expect(supply.locator("dt")).toHaveText(["Jun 2025 actual", "Jul 2025 forecast", "Jul 2025 likely range"]);
  await expect(supply.locator("dd")).toHaveText(["3,487 units", "8,360 unitslikely high, refill after stock run-down", "5,934–10,786 units"]);
  await expect(page.getByTestId("copy-excel")).toHaveCSS("background-color", INK_FILL);
  await expect(page.getByTestId("submit")).toHaveText("Save as submitted version");
  await expect(page.getByTestId("excel-note")).toHaveText("The Excel copy includes units by month and product, split by the same shares as Plan.");
  await expect(page.getByTestId("supply-flag")).toHaveCount(0);

  await tab(page, "Plan");
  await setAllPrices(page, "100");
  await addEofy(page);
  await tab(page, "Report");
  await expect(page.getByTestId("report-headline")).toHaveText("Next 12 months: 107,716 units, A$10,771,565.");
  await expect(page.getByTestId("report-headline-note")).toHaveText("At the entered product prices. Includes end of financial year, +816 units.");
  await expect(page.getByTestId("report-summary")).toContainText(
    "June 2026 includes the end of financial year (+816 units); they come out of July 2026, which this forecast doesn't cover.",
  );
  if (browserName === "chromium") {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.getByTestId("copy-excel").click();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied.split("\n")[0]).toBe("Brand A forecast from Jul 2025, based on actuals to Jun 2025.");
    expect(copied).toContain("Month\tBrand A 10 mg tablet, 28\tBrand A 20 mg tablet, 28\tBrand A 40 mg tablet, 28\tBrand total");
  }
  await noMonospace(page);
  await noSidewaysScroll(page);
  expect(errors).toEqual([]);
});

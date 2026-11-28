import { expect, test } from "@playwright/test";
import { noSidewaysScroll, open, reset, setAllPrices, setPrice, SKUS, tab, upload, watch } from "./helpers";

test.beforeEach(async () => reset());

test("the Report headline follows the prices", async ({ page }) => {
  await open(page);
  await tab(page, "Plan");
  await setAllPrices(page, "250");
  await tab(page, "Report");
  await expect(page.getByTestId("report-headline")).toHaveText("Next 12 months: 106,900 units, A$26,725,000.");
  await expect(page.getByTestId("report-headline-note")).toHaveText("At the entered product prices.");
  await tab(page, "Plan");
  await setAllPrices(page, "300");
  await tab(page, "Report");
  await expect(page.getByTestId("report-headline")).toHaveText("Next 12 months: 106,900 units, A$32,070,000.");
});

test("bad price input is refused and the old value comes back", async ({ page }) => {
  await open(page);
  await tab(page, "Plan");
  const price = page.locator(`#price-${SKUS[0]}`);
  await expect(price).toHaveValue("");
  await setPrice(page, "-5");
  await expect(price).toHaveValue("");
  await setPrice(page, "abc");
  await expect(price).toHaveValue("");
  await setPrice(page, "12.5");
  await expect(price).toHaveValue("12.5");
  await setPrice(page, "0");
  await expect(price).toHaveValue("12.5");
  await expect(page.getByRole("alert").filter({ hasText: "Enter a number above 0." })).toBeVisible();
});

test("an engine that stops mid-session is announced, with Retry and saved data", async ({ page }) => {
  const errors = await open(page);
  await tab(page, "Report");
  await expect(page.getByTestId("saved")).toHaveCount(0);
  await page.route("**/engine/health", (route) => route.fulfill({ json: { status: "unreachable" } }));
  await page.route("**/engine/runs/**", (route) => route.fulfill({ status: 502, json: { detail: "The forecast engine is not responding." } }));
  await page.getByTestId("submit").click();
  await expect(page.getByTestId("engine-stopped")).toBeVisible({ timeout: 20000 });
  await expect(page.getByTestId("submit")).toBeDisabled();
  await page.getByTestId("engine-retry").click();
  await expect(page.getByRole("alert").filter({ hasText: "still not responding" })).toBeVisible();
  await page.getByTestId("use-saved").click();
  await expect(page.getByTestId("saved")).toHaveText("Saved data, read only", { timeout: 60000 });
  await expect(page.getByTestId("snapshot-sentence")).toBeVisible({ timeout: 60000 });
  expect(errors.filter((e) => !/502|Failed to load resource|health/.test(e))).toEqual([]);
});

test("brands with no forecast say so on every step, in plain words", async ({ page }) => {
  // The demo data forecasts every brand; this answer leaves BRAND-F out, as the engine does for a brand with too little history.
  await page.route("**/engine/runs/*/phasing?*", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.products = body.products.filter((p: { product: string }) => p.product !== "BRAND-F");
    body.skips = [{ product: "BRAND-F", reason: "too little history" }];
    await route.fulfill({ response, json: body });
  });
  await open(page);
  await page.getByTestId("brand-select").selectOption("BRAND-F");
  for (const name of ["Snapshot", "Plan", "Report"]) {
    await tab(page, name);
    await expect(page.getByTestId("no-forecast")).toHaveText("Not enough recent orders to forecast this brand.");
    await expect(page.locator("main")).not.toContainText(/inspect skips|calendar_ridge|\.xlsx|The engine returned no/);
  }
});

test("keyboard: arrow keys move across the steps", async ({ page }, info) => {
  test.skip((info.project.use.viewport?.width ?? 1440) < 500, "desktop keyboard path");
  await open(page);
  const nav = page.locator("nav[aria-label=Steps]");
  await nav.getByRole("button", { name: "Upload", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(nav.getByRole("button", { name: "Snapshot", exact: true })).toBeFocused();
  await page.keyboard.press("End");
  await expect(nav.getByRole("button", { name: "Report", exact: true })).toBeFocused();
});

test("structure: one h1, no empty headers, labels on interactive things only", async ({ page }) => {
  await open(page);
  for (const name of ["Snapshot", "Plan", "Report", "Upload"]) {
    await tab(page, name);
    await expect(page.locator("h1")).toHaveCount(1);
    const empty = await page.locator("th").evaluateAll((els) => els.filter((e) => !(e.textContent ?? "").trim()).length);
    expect(empty, `${name} has an empty th`).toBe(0);
    const stray = await page.locator("span[aria-label]:not([role])").count();
    expect(stray, `${name} has aria-label on a plain span`).toBe(0);
    await noSidewaysScroll(page);
  }
  // Uploading again from the Upload tab replaces the run and opens the Snapshot.
  await upload(page);
});

test("phone: the price box and every button are 44 px", async ({ page }, info) => {
  test.skip((info.project.use.viewport?.width ?? 1440) > 500, "phone layout only");
  await open(page);
  await tab(page, "Plan");
  const box = await page.locator(`#price-${SKUS[0]}`).evaluate((el) => (el.closest("label") as HTMLElement).getBoundingClientRect().height);
  expect(box).toBeGreaterThanOrEqual(44);
  // The placeholder fits inside the box: no clipped "unit".
  const fits = await page.locator(`#price-${SKUS[0]}`).evaluate((el) => {
    const input = el as HTMLInputElement;
    const css = getComputedStyle(input);
    const ctx = document.createElement("canvas").getContext("2d")!;
    ctx.font = `${css.fontWeight} ${css.fontSize} ${css.fontFamily}`;
    const room = input.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight);
    return ctx.measureText(input.placeholder).width <= room;
  });
  expect(fits, "price placeholder fits").toBe(true);
  for (const name of ["Snapshot", "Plan", "Report"]) {
    await tab(page, name);
    const small = await page.evaluate(() =>
      [...document.querySelectorAll("main button, main select, main summary")]
        .filter((b) => (b as HTMLElement).offsetParent && b.getBoundingClientRect().height < 44)
        .map((b) => (b.textContent ?? "").trim()),
    );
    expect(small, `${name} small targets`).toEqual([]);
  }
});

test("a sleeping engine: the top bar says it is starting, then the app goes live, not saved data", async ({ page }) => {
  const errors = watch(page);
  // A cloud engine scaled to zero answers its first health check only once it has woken.
  let first = true;
  await page.route("**/engine/health", async (route) => {
    if (first) {
      first = false;
      await new Promise((r) => setTimeout(r, 12000));
    }
    await route.continue();
  });
  await page.goto("/");
  await expect(page.getByTestId("waking")).toHaveText("Starting the forecast engine, up to a minute", { timeout: 10000 });
  await expect(page.getByTestId("upload-files")).toBeVisible({ timeout: 30000 });
  await expect(page.getByTestId("waking")).toHaveCount(0);
  await expect(page.getByTestId("saved")).toHaveCount(0);
  expect(errors).toEqual([]);
});

import { expect, type Page } from "@playwright/test";
import { readdirSync } from "node:fs";
import { join } from "node:path";

/** The three invented demo workbooks; they match the saved data in public/snapshot. */
export const UPLOADS = readdirSync(join(import.meta.dirname, "..", "fixtures", "upload")).map((f) => join(import.meta.dirname, "..", "fixtures", "upload", f));

/** BRAND-A's three products in the demo data (public/sku-mix.json). */
export const SKUS = ["SKU-A10", "SKU-A20", "SKU-A40"];

export const JUNE_SENTENCE =
  "June orders fell 65% to 3,487 units, but pharmacies still sold 9,929 units. Wholesalers ran stock down to 13.8 days, against a usual 32.7 days. Demand did not drop.";

export async function reset() {
  await fetch("http://127.0.0.1:8211/__reset", { method: "POST" }).catch(() => undefined);
}

export function watch(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  // The app must never use a browser alert: fail the test if one appears.
  page.on("dialog", (d) => {
    errors.push(`dialog: ${d.message()}`);
    void d.dismiss();
  });
  page.on("console", (m) => {
    // A pending contract v2 endpoint answers 404 by design; anything else is a failure.
    if (m.type() === "error" && !/status of 404/.test(m.text())) errors.push(m.text());
  });
  return errors;
}

/** Uploads the three demo workbooks on the Upload step and waits for the Snapshot. */
export async function upload(page: Page) {
  await page.getByTestId("upload-files").waitFor({ timeout: 60000 });
  await page.getByTestId("file-input").setInputFiles(UPLOADS);
  await expect(page.getByTestId("snapshot-sentence")).toBeVisible({ timeout: 60000 });
}

/** Opens the app, uploads this month's files and waits for the Snapshot. */
export async function open(page: Page) {
  const errors = watch(page);
  await page.goto("/");
  await upload(page);
  return errors;
}

export async function tab(page: Page, name: string) {
  await page.locator("nav[aria-label=Steps]").getByRole("button", { name, exact: true }).click();
}

/** Sets one product's price on Plan (the brand's revenue needs every product priced). */
export async function setPrice(page: Page, value: string, sku = SKUS[0]) {
  await page.locator(`#price-${sku}`).fill(value);
  await page.locator(`#price-${sku}`).press("Enter");
}

export async function setAllPrices(page: Page, value: string) {
  for (const sku of SKUS) await setPrice(page, value, sku);
}

export async function noSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

/** "8,360" to 8360. */
export const units = (text: string) => Number(text.replace(/[^\d]/g, ""));

/** The long dash is never used in the app's copy. */
export const LONG_DASH = new RegExp(String.fromCharCode(0x2014));
/** A numeric range such as "6,351" short-dash "11,545". */
export const RANGE = new RegExp(`^[\\d,]+${String.fromCharCode(0x2013)}[\\d,]+$`);

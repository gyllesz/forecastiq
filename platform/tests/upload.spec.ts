import { expect, test, type Page } from "@playwright/test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// Live: needs an engine (ENGINE_URL, default 8032) reading the invented demo workbooks.
// Run: npx playwright test -c playwright.upload.config.ts
const DIR = join(import.meta.dirname, "fixtures", "upload");
const WORKBOOKS = readdirSync(DIR);
const UUID = /^[0-9a-f-]{36}$/;
const file = (name: string) => ({ name, mimeType: "application/octet-stream", buffer: readFileSync(join(DIR, name)) });

test.beforeAll(async () => {
  const health = await fetch(`${process.env.ENGINE_URL ?? "http://127.0.0.1:8032"}/health`).catch(() => null);
  test.skip(!health?.ok, "no engine running");
});

async function open(page: Page) {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => {
    errors.push(`dialog: ${d.message()}`);
    void d.dismiss();
  });
  await page.goto("/verify-upload");
  await expect(page.getByTestId("upload-files")).toBeVisible();
  return errors;
}

test("the three workbooks build a dataset with no second click", async ({ page }) => {
  const errors = await open(page);
  await page.getByTestId("file-input").setInputFiles(WORKBOOKS.map(file));
  await expect(page.getByTestId("files-end")).toHaveText("All three files run to Jun 2025.");
  await expect(page.getByTestId("dataset-id")).toHaveText(UUID, { timeout: 120000 });
  expect(errors).toEqual([]);
});

test("a wrong file gets a plain error and nothing is built", async ({ page }) => {
  const errors = await open(page);
  await page.getByTestId("file-input").setInputFiles({ name: "notes.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4") });
  await expect(page.getByTestId("upload-error")).toHaveText("notes.pdf is not a CSV or Excel file. Add .csv or .xlsx files.");
  await page.getByTestId("file-input").setInputFiles(file("orders.xlsx"));
  await expect(page.getByTestId("still-needed")).toHaveText("Still needed: pharmacy sales, wholesaler stock.");
  await expect(page.getByTestId("dataset-id")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("other files go up as one CSV and the engine accepts it", async ({ page }) => {
  const errors = await open(page);
  const months: string[] = [];
  for (let y = 2023; y <= 2025; y++) for (let m = 1; m <= 12; m++) months.push(`${y}-${String(m).padStart(2, "0")}`);
  const orders = ["Posting Date,Document Type,Quantity,Material #,Profit Center: Short Text2"]
    .concat(months.map((d, i) => `${d}-15,RV,${-(100 + (i % 7) * 10)},S1,TESTBRAND`))
    .join("\n");
  const head = (label: string) => [`Month,,${months.map((d) => `${d}-28`).join(",")}`, `Brand,Material,${months.map(() => label).join(",")}`];
  const sales = [...head("Sales units"), `TESTBRAND,S1,${months.map((_, i) => 90 + (i % 5) * 4).join(",")}`].join("\n");
  const doh = [...head("Stock days"), `TESTBRAND,S1,${months.map((_, i) => 20 + (i % 4)).join(",")}`].join("\n");
  const csv = (name: string, text: string) => ({ name, mimeType: "text/csv", buffer: Buffer.from(text) });
  await page.getByTestId("file-input").setInputFiles([csv("orders.csv", orders), csv("sales.csv", sales), csv("stock.csv", doh)]);
  await expect(page.getByTestId("dataset-id")).toHaveText(UUID, { timeout: 120000 });
  expect(errors).toEqual([]);
});

test("no sideways scroll and touch targets reach 44px at phone width", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 393, height: 852 }, hasTouch: true });
  const page = await context.newPage();
  await open(page);
  await page.getByTestId("file-input").setInputFiles(file("orders.xlsx"));
  await expect(page.getByTestId("file-orders")).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  for (const locator of [page.getByTestId("upload-files"), page.getByRole("button", { name: /^Remove / }).first()]) {
    const box = await locator.boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(44);
  }
  await context.close();
});

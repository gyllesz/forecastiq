// Headless dark-mode screenshots of each step at 1440 and 390 px, from a running app (live engine
// or the fixture engine). Uploads the three workbooks in tests/fixtures/upload, so the run is the
// one the Upload step makes. Usage: node scripts/shots.mjs <appUrl> <outDir> [--legacy]
// --legacy drives the pre-trim app (its "Use default data" button) for before/after pairs.
// --html also saves each step's rendered page, scripts removed, for static audits (slopcheck).
// Also saves the approved design's extra states: 1b-upload-early (a file that ends a month early),
// 3c-plan-factor (an external factor included, prices entered) and 3d-plan-factor-removed (with Undo).
import { chromium } from "@playwright/test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [base = "http://127.0.0.1:3401", out = "shots"] = process.argv.slice(2);
const legacy = process.argv.includes("--legacy");
const html = process.argv.includes("--html");
const XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const uploads = join(import.meta.dirname, "..", "tests", "fixtures", "upload");
mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
for (const width of [1440, 390]) {
  const context = await browser.newContext({ viewport: { width, height: width > 500 ? 900 : 844 }, colorScheme: "dark", deviceScaleFactor: 2, reducedMotion: "reduce" });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && !/status of 404/.test(m.text()) && errors.push(m.text()));
  const tab = (name) => page.locator("nav[aria-label=Steps]").getByRole("button", { name, exact: true }).click();
  const shot = async (name) => {
    await page.mouse.move(0, 0);
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(out, `${name}-dark-${width}.png`), fullPage: true });
    if (html && width > 500) {
      const frozen = await page.evaluate((origin) => {
        // The page's own CSS, inlined and pinned to the dark scheme, so an audit browser in light mode sees what was captured.
        const css = [...document.styleSheets]
          .map((sheet) => {
            try {
              return [...sheet.cssRules].map((r) => r.cssText).join("\n");
            } catch {
              return "";
            }
          })
          .join("\n")
          .replace(/@media \(prefers-color-scheme: dark\)/g, "@media all");
        const doc = document.documentElement.cloneNode(true);
        doc.querySelectorAll("script, next-route-announcer, nextjs-portal, link[rel=stylesheet], style").forEach((n) => n.remove());
        const style = document.createElement("style");
        style.textContent = css;
        doc.querySelector("head").append(style);
        const head = doc.querySelector("head");
        const baseEl = document.createElement("base");
        baseEl.href = origin + "/";
        head.prepend(baseEl);
        return "<!doctype html>" + doc.outerHTML;
      }, new URL(base).origin);
      writeFileSync(join(out, `${name}.html`), frozen);
    }
  };
  await page.goto(base);
  if (legacy) {
    await page.getByTestId("laptop-files").waitFor({ timeout: 60000 });
    await shot("1-upload");
    await page.getByTestId("laptop-files").click();
  } else {
    // Hold the build for a moment so the Upload step is captured with its three files listed.
    let release;
    const held = new Promise((r) => (release = r));
    await page.route("**/engine/datasets/lilly", async (route) => {
      await held;
      await route.continue();
    });
    await page.getByTestId("upload-files").waitFor({ timeout: 60000 });
    await page.getByTestId("file-input").setInputFiles(readdirSync(uploads).map((f) => join(uploads, f)));
    await page.getByTestId("files-end").waitFor({ timeout: 30000 });
    await shot("1-upload");
    release();
  }
  await page.getByTestId("snapshot-sentence").waitFor({ timeout: 120000 });
  await page.getByTestId("orders-chart").waitFor({ timeout: 60000 });
  await shot("2-snapshot");
  await tab("Plan");
  await page.getByTestId("plan-table").waitFor({ timeout: 60000 });
  await shot("3-plan");
  await page.getByTestId("change-month").click();
  await page.getByTestId("cell-panel").waitFor();
  // As drawn: Alex's note typed, so Save is ready.
  if (!legacy) await page.getByTestId("cell-panel").getByLabel("Note", { exact: true }).fill("Wholesaler One shifts its July order into August.");
  await page.mouse.move(0, 0);
  await page.screenshot({ path: join(out, `4-sheet-dark-${width}.png`) });
  await page.keyboard.press("Escape");
  if (!legacy) {
    // An external factor with prices entered (the prices are Alex's inputs, as drawn).
    for (const [sku, price] of [["SKU-A10", "62"], ["SKU-A20", "98"], ["SKU-A40", "165"]]) {
      await page.locator(`#price-${sku}`).fill(price);
      await page.locator(`#price-${sku}`).press("Enter");
    }
    const factors = page.getByTestId("external-factors");
    await factors.getByTestId("add-factor").click();
    await factors.getByLabel("Forecast month", { exact: true }).selectOption({ label: "Jun 2026" });
    await factors.getByLabel("External factor", { exact: true }).fill("End of financial year");
    await factors.getByLabel("Expected change in orders (%)", { exact: true }).fill("10");
    await factors.getByLabel("Note", { exact: true }).fill("Wholesalers buy ahead of 30 June.");
    await factors.getByRole("button", { name: "Add factor", exact: true }).click();
    await page.getByTestId("event-card").waitFor();
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot("3c-plan-factor");
    await page.getByTestId("event-card").getByRole("button", { name: /^Remove / }).click();
    await page.getByTestId("factor-removed").waitFor();
    await shot("3d-plan-factor-removed");
    await page.getByTestId("factor-removed").getByRole("button", { name: "Undo" }).click();
    await page.getByTestId("event-card").waitFor();
  }
  await tab("Report");
  await page.getByTestId("report-summary").waitFor({ timeout: 60000 });
  await page.waitForTimeout(1500);
  await shot("5-report");
  if (!legacy) {
    // Upload again with a pharmacy sales file that ends a month early (Jul 2024 to May 2025), held before the build.
    const early = await context.newPage();
    await early.route("**/engine/datasets/lilly", () => new Promise(() => undefined));
    await early.goto(base);
    await early.getByTestId("upload-files").waitFor({ timeout: 60000 });
    const months = Array.from({ length: 11 }, (_, i) => { const d = new Date(Date.UTC(2024, 6 + i, 28)); return d.toISOString().slice(0, 10); });
    const rows = ["A", "B", "C", "D", "E", "F"].map((b) => `BRAND-${b},SKU-${b}1,${months.map(() => 1000).join(",")}`);
    const csv = [`Month,,${months.join(",")}`, `Brand,Material,${months.map(() => "Sales units").join(",")}`, ...rows].join("\n");
    await early.getByTestId("file-input").setInputFiles([
      { name: "orders.xlsx", mimeType: XLSX, buffer: readFileSync(join(uploads, "orders.xlsx")) },
      { name: "pharmacy-sales-jul-2024-to-may-2025.csv", mimeType: "text/csv", buffer: Buffer.from(csv) },
      { name: "wholesaler-stock.xlsx", mimeType: XLSX, buffer: readFileSync(join(uploads, "wholesaler-stock.xlsx")) },
    ]);
    await early.getByTestId("files-end").waitFor({ timeout: 30000 });
    await early.waitForTimeout(300);
    await early.screenshot({ path: join(out, `1b-upload-early-dark-${width}.png`), fullPage: true });
    await early.close();
  }
  if (errors.length) console.log(`${width}: console errors`, errors);
  await context.close();
}
await browser.close();
console.log(`screenshots in ${out}`);

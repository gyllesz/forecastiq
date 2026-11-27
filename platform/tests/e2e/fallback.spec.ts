import { expect, test } from "@playwright/test";
import { JUNE_SENTENCE, tab, upload, watch } from "./helpers";

test("engine down: the saved data drives every step from the one upload, read only", async ({ page }) => {
  await page.route("**/engine/**", (route) =>
    route.request().url().endsWith("/engine/health") ? route.fulfill({ json: { status: "unreachable" } }) : route.abort(),
  );
  const errors = watch(page);
  await page.goto("/");
  await expect(page.getByTestId("saved")).toHaveText("Saved data, read only");
  await upload(page);
  await expect(page.getByTestId("snapshot-sentence")).toHaveText(JUNE_SENTENCE);
  await tab(page, "Plan");
  await expect(page.getByTestId("plan-year")).toHaveText(/^\d{1,3}(,\d{3})+$/);
  await tab(page, "Report");
  await expect(page.getByTestId("report-summary")).toContainText("Brand A: June orders were");
  await expect(page.getByTestId("outlook-last-year")).toContainText("units");
  await expect(page.getByTestId("submit")).toBeDisabled();
  expect(errors.filter((e) => !/Failed to load resource/.test(e))).toEqual([]);
});

test("engine down, files that are not the saved data: a plain error", async ({ page }) => {
  await page.route("**/engine/**", (route) =>
    route.request().url().endsWith("/engine/health") ? route.fulfill({ json: { status: "unreachable" } }) : route.abort(),
  );
  await page.goto("/");
  await page.getByTestId("upload-files").waitFor({ timeout: 60000 });
  const months = ["2025-04", "2025-05", "2025-06"];
  const csv = (name: string, text: string) => ({ name, mimeType: "text/csv", buffer: Buffer.from(text) });
  const orders = ["Posting Date,Document Type,Quantity,Material #,Profit Center: Short Text2", ...months.map((m) => `${m}-15,RV,-100,S1,BRAND-X`)].join("\n");
  const wide = (label: string, v: number) => [`Month,,${months.map((m) => `${m}-28`).join(",")}`, `Brand,Material,${months.map(() => label).join(",")}`, `BRAND-X,S1,${months.map(() => v).join(",")}`].join("\n");
  await page.getByTestId("file-input").setInputFiles([csv("o.csv", orders), csv("s.csv", wide("Sales units", 90)), csv("k.csv", wide("Stock days", 20))]);
  await expect(page.getByTestId("upload-error")).toHaveText(
    "These files are not the saved data, and saved data cannot take new files. Start the engine to forecast them.",
  );
  await expect(page.getByTestId("build-again")).toBeVisible();
});

test("engine down and no saved data: one clear state with Retry", async ({ page }) => {
  await page.route("**/engine/health", (route) => route.fulfill({ json: { status: "unreachable" } }));
  await page.route("**/snapshot/index.json", (route) => route.fulfill({ status: 404, body: "" }));
  await page.goto("/");
  await expect(page.getByTestId("topbar")).toContainText("Engine not reachable, no saved data");
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
});

// Shared steps for the skeleton end-to-end tests. Only the synthetic fixtures are ever
// uploaded (team practice: no real or redacted bill anywhere).
import { readdir } from "node:fs/promises";
import path from "node:path";
import { expect, type APIRequestContext, type Page } from "@playwright/test";

export const BASE_URL = "http://localhost:3100";

/** The server's SKELETON_TMP_DIR (playwright.config.ts). */
export const TMP_ROOT = path.resolve(__dirname, "../../.tmp/skeleton");

export const READABLE_FIXTURE = path.resolve(
  __dirname,
  "../../fixtures/synthetic/skeleton-bill.pdf",
);
export const FAILING_FIXTURE = path.resolve(
  __dirname,
  "../../fixtures/synthetic/skeleton-bill-fail.pdf",
);

/** Every file (not folder) left under the temporary root. */
export async function filesLeft(): Promise<string[]> {
  const entries = await readdir(TMP_ROOT, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
}

/** Every session folder left under the temporary root. */
export async function sessionFoldersLeft(): Promise<string[]> {
  const entries = await readdir(TMP_ROOT, { withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

/**
 * Opens the start screen, gives consent, declares, and arrives at the upload screen. Then answers
 * the bill stage, which document-intake (the container's C8 since its code-generation Step 50) asks
 * before any file; the skeleton's screens do not ask it yet, so the test does, as the screen will.
 */
export async function passStartScreen(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.getByTestId("start-continue")).toBeEnabled();
  await page.getByTestId("start-notice-shown").check();
  await page.getByTestId("start-processing-consent").check();
  await page.getByTestId("start-authorised").check();
  await page.getByTestId("start-continue").click();
  await expect(page).toHaveURL(/\/upload$/);
  const staged = await page.request.put("/api/case/bill-stage", {
    headers: { Origin: BASE_URL },
    data: { billStage: "at-discharge" },
  });
  expect(staged.status()).toBe(204);
}

/** Uploads one fixture and starts the check, arriving at the report screen. */
export async function uploadAndCheck(page: Page, fixture: string): Promise<void> {
  await page.getByTestId("upload-file-input").setInputFiles(fixture);
  await page.getByTestId("upload-send").click();
  await expect(page.getByTestId("upload-row-state")).toHaveText("Uploaded");
  await page.getByTestId("upload-start-check").click();
  await expect(page).toHaveURL(/\/report$/);
  await expect(page.getByTestId("report-content")).toBeVisible();
  await expect(page.getByTestId("report-part-summary")).toBeVisible();
}

/** The wording version the report shows (units/findings-report/wording/contentVersion.ts). */
export const CONTENT_VERSION = "text-2026.12.2";

/** The current `hbc_session` value in the page's browser context. */
export async function sessionCookie(page: Page): Promise<string> {
  const cookie = (await page.context().cookies()).find((c) => c.name === "hbc_session");
  expect(cookie).toBeDefined();
  return cookie!.value;
}

/** A state-changing API call with our own Origin, as the screens send it. */
export function postAs(
  request: APIRequestContext,
  urlPath: string,
  cookie: string,
  data?: unknown,
) {
  return request.post(`/api${urlPath}`, {
    headers: { Origin: BASE_URL, Cookie: `hbc_session=${cookie}` },
    data,
  });
}

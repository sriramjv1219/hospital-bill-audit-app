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
 * Opens M1 and presses "Start my check", which starts the session, arriving at M2 (family-ui
 * code-generation Step 23). M1 never starts a session on load, so a spec that needs a session
 * without consent starts here.
 */
export async function startSession(page: Page): Promise<void> {
  await page.goto("/");
  await expect(page.getByTestId("start-start")).toBeEnabled();
  await page.getByTestId("start-start").click();
  await expect(page).toHaveURL(/\/consent$/);
}

/**
 * On M2: "Mine", the authorisation and the consent, then Continue, arriving at M3. Then answers
 * "When are you checking?" on M3, which document-intake asks before any file (its C8 since its
 * code-generation Step 50).
 */
export async function passConsent(page: Page): Promise<void> {
  await page.getByTestId("consent-whose-self").check();
  await page.getByTestId("consent-authorised").check();
  await page.getByTestId("consent-agree").check();
  await page.getByTestId("consent-continue").click();
  await expect(page).toHaveURL(/\/upload$/);
  await page.getByTestId("upload-stage-at-discharge").check();
  await expect(page.getByTestId("upload-choose-files")).not.toHaveAttribute("aria-disabled");
}

/**
 * Opens the start screen, gives consent, declares, and arrives at the upload screen with the bill
 * stage answered (family-ui Step 23: the same name and signature, on M1 and M2).
 */
export async function passStartScreen(page: Page): Promise<void> {
  await startSession(page);
  await passConsent(page);
}

/** The upload rows of the shown page (Next.js may keep a left page mounted but hidden). */
function receivedRows(page: Page) {
  return page.locator(
    '[data-testid="upload-row"]:visible:is([data-state="done"], [data-state="released"])',
  );
}

/** Adds one fixture on M3 and waits until the server has received it. */
export async function addFile(page: Page, fixture: string): Promise<void> {
  const before = await receivedRows(page).count();
  await page.getByTestId("upload-file-input").setInputFiles(fixture);
  await expect(receivedRows(page)).toHaveCount(before + 1, { timeout: 30_000 });
}

/** Uploads one fixture and starts the check, arriving at the report screen through M4. */
export async function uploadAndCheck(page: Page, fixture: string): Promise<void> {
  await addFile(page, fixture);
  await page.getByTestId("upload-start-check").click();
  await expect(page).toHaveURL(/\/report$/, { timeout: 60_000 });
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

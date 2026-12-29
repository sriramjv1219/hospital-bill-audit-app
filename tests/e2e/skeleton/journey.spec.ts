// The walking-skeleton journey end to end on phone-sized and desktop Chromium
// (functional-spec.md section 7; US2.1, US7.5, US5.4; NFR7.7, NFR8.3, FR10.3).
import { readFile } from "node:fs/promises";
import { expect, test, type Request } from "@playwright/test";
import {
  BASE_URL,
  CONTENT_VERSION,
  discardEverything,
  FAILING_FIXTURE,
  filesLeft,
  finishCheck,
  passStartScreen,
  postAs,
  READABLE_FIXTURE,
  sessionCookie,
  sessionFoldersLeft,
  startSession,
  uploadAndCheck,
} from "./helpers";
import { TEXT_VERSIONS } from "@/text/catalogue";

const CONSENT_VERSIONS = {
  noticeVersion: TEXT_VERSIONS.notice,
  consentWordingVersion: TEXT_VERSIONS.consentWording,
} as const;

test("the full journey: upload, report, PDF on the device, discard", async ({ page }) => {
  await passStartScreen(page);
  await uploadAndCheck(page, READABLE_FIXTURE);
  await expect(page.getByTestId("report-rule-version")).toHaveText("stand-in-0");
  await expect(page.getByTestId("report-reference-versions")).toContainText("stand-in-0");
  await expect(page.getByTestId("report-content-version")).toHaveText(CONTENT_VERSION);
  await expect(page.getByTestId("report-part-checks")).toHaveAttribute("data-state", "ready");
  await expect(page.getByTestId("report-part-disclaimers")).toBeVisible();
  // The original was deleted once read (US7.5, NFR8.3).
  expect(await filesLeft()).toEqual([]);
  const oldCookie = await sessionCookie(page);

  // Download PDF: built on the device; no request carries it to the server (FR10.3).
  const sent: Request[] = [];
  page.on("request", (request) => sent.push(request));
  const downloadStarted = page.waitForEvent("download");
  await page.getByTestId("report-download-pdf").click();
  const download = await downloadStarted;
  // family-ui Step 41: the file is named by the day it was made (IST).
  expect(download.suggestedFilename()).toMatch(/^bill-check-\d{4}-\d{2}-\d{2}\.pdf$/);
  const pdf = await readFile(await download.path());
  expect(pdf.subarray(0, 8).toString("latin1")).toBe("%PDF-1.4");
  expect(pdf.toString("latin1")).toContain("stand-in-0");
  expect(pdf.toString("latin1")).toContain(CONTENT_VERSION);
  await expect(page.getByTestId("report-pdf-notice")).toBeVisible();
  // The only state-changing call allowed after the tap is the idle keep-alive with its fixed body
  // (family-ui Step 43; security design section 8): nothing of the report.
  const toServer = sent.filter((r) => r.url().startsWith(BASE_URL) && r.method() !== "GET");
  for (const request of toServer) {
    expect(new URL(request.url()).pathname).toBe("/api/session/keep-alive");
    expect(request.postData()).toBe('{"kind":"interaction"}');
  }

  // Discard everything: the session's folder is gone and the old cookie no longer works.
  await discardEverything(page);
  expect(await filesLeft()).toEqual([]);
  expect(await sessionFoldersLeft()).toEqual([]);
  const later = await postAs(page.request, "/consent", oldCookie, {
    noticeShown: true,
    processingConsent: true,
    ...CONSENT_VERSIONS,
  });
  expect(later.status()).toBe(401);
  expect((await later.json()).code).toBe("SESSION_INVALID");
});

test("a bill that cannot be read: page failed, original still deleted, checks not run", async ({
  page,
}) => {
  await passStartScreen(page);
  await uploadAndCheck(page, FAILING_FIXTURE);
  const progress = await page.request.get("/api/progress");
  expect(await progress.json()).toMatchObject({ failedPages: 1, reportReady: true });
  await expect(page.getByTestId("report-part-checks")).toBeVisible();
  await expect(page.getByTestId("report-part-limitations")).toBeVisible();
  expect(await filesLeft()).toEqual([]);
  await finishCheck(page);
  expect(await sessionFoldersLeft()).toEqual([]);
});

test("the session cookie is HttpOnly, Secure and SameSite=Lax, and never in a URL", async ({
  page,
}) => {
  const urls: string[] = [];
  page.on("request", (request) => urls.push(request.url()));
  page.on("framenavigated", (frame) => urls.push(frame.url()));
  await passStartScreen(page);
  await uploadAndCheck(page, READABLE_FIXTURE);
  const cookie = (await page.context().cookies()).find((c) => c.name === "hbc_session")!;
  expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: "Lax", path: "/" });
  expect(cookie.expires).toBe(-1); // session lifetime only
  expect(urls.length).toBeGreaterThan(5);
  for (const url of urls) {
    expect(url).not.toContain(cookie.value);
    expect(url).not.toMatch(/ses_[A-Za-z0-9_-]{22}/);
  }
  expect(await page.evaluate(() => document.cookie)).not.toContain("hbc_session");
  await discardEverything(page);
});

test("two browser contexts see only their own data", async ({ browser }) => {
  const first = await browser.newContext();
  const second = await browser.newContext();
  try {
    const a = await first.newPage();
    const b = await second.newPage();
    await passStartScreen(a);
    await uploadAndCheck(a, READABLE_FIXTURE);
    await passStartScreen(b);
    expect(await sessionCookie(a)).not.toBe(await sessionCookie(b));
    // B has no job and no report; A's report is not visible to B.
    // No job yet: 404 NOT_FOUND (409 JOB_RUNNING only while one is preparing).
    expect((await b.request.get("/api/report")).status()).toBe(404);
    expect((await b.request.get("/api/progress")).status()).toBe(404);
    expect((await a.request.get("/api/report")).status()).toBe(200);
    await discardEverything(a);
    const discarded = await b.request.delete("/api/session", { headers: { Origin: BASE_URL } });
    expect(discarded.status()).toBe(202);
  } finally {
    await first.close();
    await second.close();
  }
  expect(await sessionFoldersLeft()).toEqual([]);
});

test("a state-changing call from another site is refused", async ({ page }) => {
  await startSession(page);
  const response = await page.request.post("/api/consent", {
    headers: { Origin: "https://attacker.example" },
    data: { noticeShown: true, processingConsent: true, ...CONSENT_VERSIONS },
  });
  expect(response.status()).toBe(403);
  expect((await response.json()).code).toBe("ORIGIN_REJECTED");
  expect(response.headers()["cache-control"]).toBe("no-store");
  await page.request.delete("/api/session", { headers: { Origin: BASE_URL } });
});

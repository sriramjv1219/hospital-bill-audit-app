// family-ui code generation Steps 40, 41 and 47 (W20; US5.4; BR7.3 to BR7.5; NFR8.4; S19;
// security design section 8): the PDF made on the device. Desktop downloads it by its dated name;
// a phone-sized page with the Web Share API shares the file instead (the share is a stub here). The
// request log after the tap holds only the PDF chunk and the session reads. Synthetic bill only.
import { readFile } from "node:fs/promises";
import { expect, test, type Request } from "@playwright/test";
import {
  BASE_URL,
  passStartScreen,
  READABLE_FIXTURE,
  sessionFoldersLeft,
  uploadAndCheck,
} from "../skeleton/helpers";

const OWN = { Origin: BASE_URL };

test.afterEach(async ({ page }) => {
  await page.request.delete("/api/session", { headers: OWN });
  await expect.poll(sessionFoldersLeft, { timeout: 10_000 }).toEqual([]);
});

/** S19: what may leave the device after the tap. */
function allowedAfterTap(request: Request): boolean {
  const url = new URL(request.url());
  if (url.origin !== BASE_URL) return false;
  if (url.pathname.startsWith("/_next/static/")) return request.method() === "GET";
  if (request.method() === "GET") {
    return ["/api/session/status", "/api/progress"].includes(url.pathname);
  }
  return (
    request.method() === "POST" &&
    url.pathname === "/api/session/keep-alive" &&
    ['{"kind":"interaction"}', '{"kind":"keep-going"}'].includes(request.postData() ?? "")
  );
}

test("desktop: the report downloads as bill-check-YYYY-MM-DD.pdf and nothing else is sent", async ({
  page,
}) => {
  await passStartScreen(page);
  await uploadAndCheck(page, READABLE_FIXTURE);
  const after: Request[] = [];
  page.on("request", (r) => after.push(r));
  const downloaded = page.waitForEvent("download");
  await page.getByTestId("report-download-pdf").click();
  const download = await downloaded;
  expect(download.suggestedFilename()).toMatch(/^bill-check-\d{4}-\d{2}-\d{2}\.pdf$/);
  const pdf = await readFile(await download.path());
  expect(pdf.subarray(0, 8).toString("latin1")).toBe("%PDF-1.4");
  // The standard fonts by name only; no font file is embedded (founder decision 2026-12-29).
  expect(pdf.toString("latin1")).toContain("/BaseFont /Helvetica");
  expect(pdf.toString("latin1")).not.toMatch(/\/FontFile/);
  await expect(page.getByTestId("report-pdf-notice")).toBeVisible();
  const refused = after.filter((r) => !allowedAfterTap(r)).map((r) => `${r.method()} ${r.url()}`);
  expect(refused).toEqual([]);
  // The object URL was revoked after the hand-over.
  expect(await page.evaluate(() => document.querySelectorAll("a[download]").length)).toBe(0);
});

test("phone-sized with the Web Share API: the PDF is shared as a file", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.addInitScript(() => {
    const shared: { name: string; type: string; size: number }[] = [];
    (window as unknown as { __shared: typeof shared }).__shared = shared;
    Object.defineProperty(navigator, "canShare", {
      configurable: true,
      value: (data: { files?: File[] }) => Array.isArray(data.files),
    });
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: async (data: { files: File[] }) => {
        for (const f of data.files) shared.push({ name: f.name, type: f.type, size: f.size });
      },
    });
  });
  await passStartScreen(page);
  await uploadAndCheck(page, READABLE_FIXTURE);
  await page.getByTestId("report-download-pdf").click();
  await page.getByTestId("report-share").click();
  await expect(page.getByTestId("report-pdf-notice")).toBeVisible();
  const shared = await page.evaluate(
    () =>
      (window as unknown as { __shared: { name: string; type: string; size: number }[] }).__shared,
  );
  expect(shared).toHaveLength(1);
  expect(shared[0]!.name).toMatch(/^bill-check-\d{4}-\d{2}-\d{2}\.pdf$/);
  expect(shared[0]!.type).toBe("application/pdf");
  expect(shared[0]!.size).toBeGreaterThan(1_000);
});

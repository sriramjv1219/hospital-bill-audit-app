// case-processing code-generation Step 29: the real unit end to end, on the production build with
// the `skeleton` profile, where the worker inside the app process runs the jobs on the in-memory
// store (AC3.9.1, AC3.9.2, AC6.7.1; FR7.3; D-CD8). Only the synthetic fixtures are uploaded.
import { expect, test, type Page } from "@playwright/test";
import {
  BASE_URL,
  FAILING_FIXTURE,
  filesLeft,
  passStartScreen,
  READABLE_FIXTURE,
  sessionCookie,
  sessionFoldersLeft,
  uploadAndCheck,
} from "../skeleton/helpers";

interface ProgressBody {
  readonly jobState: string;
  readonly steps: readonly { readonly step: string; readonly state: string }[];
  readonly reportReady: boolean;
  readonly failedPages: number;
}

const OWN = { Origin: BASE_URL };

/** Polls GET /api/progress until `done` holds, or fails after 30 s. */
async function progressUntil(page: Page, done: (body: ProgressBody) => boolean) {
  let last: ProgressBody | undefined;
  await expect
    .poll(
      async () => {
        const response = await page.request.get("/api/progress");
        if (response.status() !== 200) return false;
        last = (await response.json()) as ProgressBody;
        return done(last);
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  return last!;
}

/** Ends the session so the shared folder checks of the next test hold. */
async function discard(page: Page) {
  const discarded = await page.request.delete("/api/session", { headers: OWN });
  expect([202, 401]).toContain(discarded.status());
}

test("the progress screen moves through the five steps to the report without a reload (AC3.9.1)", async ({
  page,
}) => {
  await passStartScreen(page);
  const seen: ProgressBody[] = [];
  page.on("response", async (response) => {
    if (response.url() === `${BASE_URL}/api/progress` && response.status() === 200) {
      seen.push((await response.json()) as ProgressBody);
    }
  });
  let loads = 0;
  await page.getByTestId("upload-file-input").setInputFiles(READABLE_FIXTURE);
  await page.getByTestId("upload-send").click();
  await expect(page.getByTestId("upload-row-state")).toHaveText("Uploaded");
  page.on("load", () => void (loads += 1));
  await page.getByTestId("upload-start-check").click();
  await expect(page).toHaveURL(/\/report$/);
  await expect(page.getByTestId("report-content")).toBeVisible();
  // The client router moved from upload to progress to report: no page was loaded again.
  expect(loads).toBe(0);
  expect(seen.length).toBeGreaterThan(0);
  const last = seen.at(-1)!;
  expect(last.steps.map((s) => s.step)).toEqual([
    "read",
    "bill-model",
    "checks",
    "findings",
    "report",
  ]);
  expect(last).toMatchObject({ jobState: "completed", reportReady: true });
  expect(last.steps.every((s) => s.state === "done")).toBe(true);
  expect(await filesLeft()).toEqual([]);
  await page.getByTestId("report-discard").click();
  await expect(page.getByTestId("report-ended")).toBeVisible();
});

test("Retry after a completed job answers 422 'nothing to retry' (FR7.3)", async ({ page }) => {
  await passStartScreen(page);
  await uploadAndCheck(page, READABLE_FIXTURE);
  const retried = await page.request.post("/api/processing/retry", { headers: OWN });
  expect(retried.status()).toBe(422);
  expect(retried.headers()["cache-control"]).toBe("no-store");
  expect((await retried.json()).code).toBe("VALIDATION_FAILED");
  await page.getByTestId("report-discard").click();
  await expect(page.getByTestId("report-ended")).toBeVisible();
});

test("a document added after the report gives an updated report (AC6.7.1)", async ({ page }) => {
  await passStartScreen(page);
  await uploadAndCheck(page, READABLE_FIXTURE);
  const before = await (await page.request.get("/api/report")).json();
  // Adding a file once processing has started queues a run that reads only that file (CN-CP6).
  await page.goto("/upload");
  await page.getByTestId("upload-file-input").setInputFiles(FAILING_FIXTURE);
  await page.getByTestId("upload-send").click();
  await expect(page.getByTestId("upload-row-state")).toHaveText("Uploaded");
  const after = await progressUntil(
    page,
    (body) => body.jobState === "completed" && body.failedPages === 1,
  );
  expect(after.reportReady).toBe(true);
  const updated = await page.request.get("/api/report");
  expect(updated.status()).toBe(200);
  expect(await updated.json()).not.toEqual(before);
  // Both originals were deleted once read (NFR8.3).
  expect(await filesLeft()).toEqual([]);
  await discard(page);
  expect(await sessionFoldersLeft()).toEqual([]);
});

test("Discard everything while the job runs stops it, and nothing of the session is left (AC3.9.2)", async ({
  page,
}) => {
  await passStartScreen(page);
  await page.getByTestId("upload-file-input").setInputFiles(READABLE_FIXTURE);
  await page.getByTestId("upload-send").click();
  await expect(page.getByTestId("upload-row-state")).toHaveText("Uploaded");
  const cookie = await sessionCookie(page);
  const started = await page.request.post("/api/processing", { headers: OWN });
  expect(started.status()).toBe(202);
  // Discard at once, while the job is queued or reading.
  const discarded = await page.request.delete("/api/session", { headers: OWN });
  expect(discarded.status()).toBe(202);
  const later = await page.request.get("/api/progress", {
    headers: { Cookie: `hbc_session=${cookie}` },
  });
  expect(later.status()).toBe(401);
  await expect.poll(filesLeft, { timeout: 10_000 }).toEqual([]);
  await expect.poll(sessionFoldersLeft, { timeout: 10_000 }).toEqual([]);
});

test("a foreign Origin is refused on both processing routes (D-CD8)", async ({ page }) => {
  await passStartScreen(page);
  for (const route of ["/api/processing", "/api/processing/retry"]) {
    const response = await page.request.post(route, {
      headers: { Origin: "https://attacker.example" },
    });
    expect(response.status()).toBe(403);
    expect((await response.json()).code).toBe("ORIGIN_REJECTED");
    expect(response.headers()["cache-control"]).toBe("no-store");
  }
  // Nothing was queued: progress has no job.
  expect((await page.request.get("/api/progress")).status()).toBe(404);
  await discard(page);
});

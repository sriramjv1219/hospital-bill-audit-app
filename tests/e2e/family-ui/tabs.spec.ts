// family-ui code generation Steps 44, 45 and 47 (NFR8.5, NFR8.6; BR2.10; FD R-17; Infrastructure
// Design R-07 and R-12): two pages of one browser context on desktop. Tab visibility is driven by
// the page's own `visibilitychange` (headless pages are always visible to the browser). Synthetic
// bills only: the made-up PDF with a different trailing comment each, so each has its own checksum.
import { readFileSync } from "node:fs";
import { expect, test, type Page, type Request, type Route } from "@playwright/test";
import { TEXT } from "@/text/catalogue";
import {
  BASE_URL,
  finishCheck,
  passStartScreen,
  READABLE_FIXTURE,
  sessionFoldersLeft,
  uploadAndCheck,
} from "../skeleton/helpers";

const OWN = { Origin: BASE_URL };

test.afterEach(async ({ context }) => {
  for (const page of context.pages()) await page.unrouteAll({ behavior: "ignoreErrors" });
  await context.request.delete("/api/session", { headers: OWN });
  await expect.poll(sessionFoldersLeft, { timeout: 10_000 }).toEqual([]);
});

/** A synthetic PDF with its own trailing comment, so each file has its own checksum. */
function synthetic(n: number) {
  const bytes = Buffer.concat([readFileSync(READABLE_FIXTURE), Buffer.from(`\n%synthetic-${n}\n`)]);
  return { name: `synthetic-${n}.pdf`, mimeType: "application/pdf", buffer: bytes };
}

async function setVisible(page: Page, visible: boolean): Promise<void> {
  await page.evaluate((v) => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => (v ? "visible" : "hidden"),
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }, visible);
}

/** The file ID in an upload request's path, if any. */
function fileIdOf(request: Request): string | undefined {
  return /\/api\/uploads\/([^/]+)/.exec(new URL(request.url()).pathname)?.[1];
}

/** Fails the first listing read and holds every chunk back until `release()` (then sent as usual). */
async function holdUploads(page: Page) {
  const held: Route[] = [];
  const state = { holding: true };
  let firstList = true;
  await page.route(
    (url) => url.pathname.startsWith("/api/uploads"),
    async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (request.method() === "GET" && path === "/api/uploads" && firstList) {
        // The first listing read fails, so the tab's rebuild stays "not-read" (R-07 step 3).
        firstList = false;
        return route.fulfill({
          status: 503,
          json: { code: "STORE_UNAVAILABLE", message: "synthetic" },
          headers: { "Cache-Control": "no-store" },
        });
      }
      if (request.method() === "PATCH" && state.holding) {
        held.push(route);
        return;
      }
      return route.continue();
    },
  );
  return {
    held,
    /** New chunks go through; the ones already held stay held. */
    release: () => {
      state.holding = false;
    },
  };
}

const FILES = [1, 2, 3, 4, 5, 6];

/** The names announced with `POST /uploads` among `requests`. */
function announcedNames(requests: readonly Request[]): Set<string> {
  return new Set(
    requests
      .filter((r) => r.method() === "POST" && new URL(r.url()).pathname === "/api/uploads")
      .map((r) => (r.postDataJSON() as { fileName: string }).fileName),
  );
}

for (const variant of ["the same session", "another check started in tab B"] as const) {
  test(`R-12 (${variant}): only never-announced files are kept and sent again`, async ({
    context,
  }) => {
    const a = await context.newPage();
    // Routed before `/upload` mounts, so the screen's first list read is the one that fails.
    const { held, release } = await holdUploads(a);
    await passStartScreen(a);
    const requests: Request[] = [];
    a.on("request", (r) => requests.push(r));
    // Six files: three go in flight with their chunks held back; the others wait, never
    // announced (three files are sent at a time).
    await a.getByTestId("upload-file-input").setInputFiles(FILES.map(synthetic));
    await expect.poll(() => held.length, { timeout: 30_000 }).toBe(3);

    await setVisible(a, false);
    const announced = announcedNames(requests);
    const oldIds = new Set(requests.map(fileIdOf).filter((id): id is string => id !== undefined));
    expect(announced.size).toBeGreaterThanOrEqual(3);
    expect(announced.size).toBeLessThan(FILES.length);
    if (variant === "another check started in tab B") {
      // Tab B ends the check without telling A (a missed message), then starts another one.
      await context.request.delete("/api/session", { headers: OWN });
      const b = await context.newPage();
      await passStartScreen(b);
      await b.close();
    }
    const from = requests.length;
    release();
    await setVisible(a, true);

    await expect(a.getByTestId("upload-other-check-file")).toHaveText(
      TEXT["family.upload.other-check-file"],
    );
    // The held chunks of the dropped files now fail; nothing sends them again.
    for (const route of held) await route.abort().catch(() => undefined);
    await expect(a).toHaveURL(/\/upload$/);
    const local = FILES.map((n) => `synthetic-${n}.pdf`).filter((name) => !announced.has(name));
    for (const name of local) {
      // Each kept file is announced again from the start and completes.
      const row = a.locator('[data-testid="upload-row"]:visible', { hasText: name });
      await expect(row).toHaveAttribute("data-state", /done|released/, { timeout: 30_000 });
    }
    const later = requests.slice(from);
    expect([...announcedNames(later)].sort()).toEqual([...local].sort());
    // No request of this tab names a dropped file again.
    const resent = later
      .filter((r) => oldIds.has(fileIdOf(r) ?? ""))
      .map((r) => `${r.method()} ${new URL(r.url()).pathname}`);
    expect(resent).toEqual([]);
  });
}

test("R-17: Finish in tab A ends tab B, which holds check data", async ({ context }) => {
  const a = await context.newPage();
  await passStartScreen(a);
  await uploadAndCheck(a, READABLE_FIXTURE);
  const b = await context.newPage();
  await b.goto("/report");
  await expect(b.getByTestId("report-content")).toBeVisible();
  await finishCheck(a);
  await expect(b).toHaveURL(/\/\?end=ended$|\/$/);
  await expect(b.getByTestId("start-ending-text")).toHaveText(TEXT["family.start.ended"]);
  await expect(b.getByTestId("report-content")).toHaveCount(0);
});

test("S25: 'Start a new check' asks when another check has a listed file; cancel sends nothing", async ({
  context,
}) => {
  const a = await context.newPage();
  await passStartScreen(a);
  await a.getByTestId("upload-file-input").setInputFiles(synthetic(9));
  await expect(a.locator('[data-testid="upload-row"]:visible')).toHaveAttribute(
    "data-state",
    /done|released/,
    { timeout: 30_000 },
  );
  // Another tab of the same browser shows a Done view while A's check is live.
  const b = await context.newPage();
  await b.goto("/?end=done");
  const sent: Request[] = [];
  b.on("request", (r) => sent.push(r));
  await b.getByTestId("start-new-check").click();
  await expect(b.getByTestId("start-replace-dialog")).toContainText(
    TEXT["family.start.replace-question"],
  );
  await b.getByTestId("start-replace-dialog-cancel").click();
  await expect(b.getByTestId("start-replace-dialog")).toHaveCount(0);
  expect(sent.filter((r) => r.method() !== "GET")).toEqual([]);
  // Confirming replaces the check; tab A, which held it, is told and ends.
  await b.getByTestId("start-new-check").click();
  await b.getByTestId("start-replace-dialog-confirm").click();
  await expect(b.getByTestId("start-heading")).toBeVisible();
  await expect(a).toHaveURL(/\/\?end=ended$|\/$/);
});

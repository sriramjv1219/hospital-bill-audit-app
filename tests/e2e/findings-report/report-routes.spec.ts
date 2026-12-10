// The report route on the production build (findings-report plan Step 22; NFR7.4, NFR13.1): every
// answer of `/api/report` is `Cache-Control: no-store`, and a second request reaches the server
// rather than a cache. The first-look, findings and letters routes switch on with family-ui, which
// adds them here. Only the synthetic skeleton bill is uploaded.
import { expect, test, type APIResponse } from "@playwright/test";
import {
  BASE_URL,
  passStartScreen,
  READABLE_FIXTURE,
  sessionFoldersLeft,
  uploadAndCheck,
} from "../skeleton/helpers";

/** Nothing in the answer says it came from a cache or may be kept by one. */
function expectUncached(response: APIResponse) {
  const headers = response.headers();
  expect(headers["cache-control"]).toBe("no-store");
  expect(headers["age"]).toBeUndefined();
  expect(headers["x-nextjs-cache"]).toBeUndefined();
  expect(headers["x-nextjs-prerender"]).toBeUndefined();
  expect(headers["etag"]).toBeUndefined();
}

test("/api/report answers no-store, and a second request is served by the server", async ({
  page,
}) => {
  await passStartScreen(page);
  await uploadAndCheck(page, READABLE_FIXTURE);

  const first = await page.request.get("/api/report");
  expect(first.status()).toBe(200);
  expectUncached(first);
  const report = await first.json();
  expect(report).toMatchObject({ schemaVersion: 1, purpose: "full" });

  const second = await page.request.get("/api/report");
  expect(second.status()).toBe(200);
  expectUncached(second);
  expect((await second.json()).reportId).toBe(report.reportId);

  // Once the session is discarded, the same request is refused: no cache answered it.
  const discarded = await page.request.delete("/api/session", { headers: { Origin: BASE_URL } });
  expect(discarded.status()).toBe(202);
  const after = await page.request.get("/api/report");
  expect(after.status()).toBe(401);
  expectUncached(after);
  expect((await after.json()).code).toBe("SESSION_INVALID");
  expect(await sessionFoldersLeft()).toEqual([]);
});

test("/api/report before any check is 404 and still no-store", async ({ page }) => {
  await passStartScreen(page);
  const response = await page.request.get("/api/report");
  expect(response.status()).toBe(404);
  expectUncached(response);
  expect((await response.json()).code).toBe("NOT_FOUND");
  await page.request.delete("/api/session", { headers: { Origin: BASE_URL } });
});

test("/api/report refuses an unknown query and an extra parameter", async ({ page }) => {
  await passStartScreen(page);
  await uploadAndCheck(page, READABLE_FIXTURE);
  const withPack = await page.request.get("/api/report?disputePack=true");
  expect(withPack.status()).toBe(200);
  expectUncached(withPack);
  const bad = await page.request.get("/api/report?disputePack=yes");
  expect(bad.status()).toBe(422);
  expectUncached(bad);
  const extra = await page.request.get("/api/report?admin=1");
  expect(extra.status()).toBe(422);
  await page.request.delete("/api/session", { headers: { Origin: BASE_URL } });
});

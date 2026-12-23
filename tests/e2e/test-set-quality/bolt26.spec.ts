// The Bolt 26 routes on the production build (test-set-quality code-generation Step 54; NFR7.5,
// NFR7.11): a made-up C5 result file imported and read back; a promotion of a synthetic-only run
// refused (RF2 A: synthetic runs never promote); the dashboard answering with ratings or "ratings
// unavailable", never cached; and an export start refused while no residency decision is in force.
// The identity provider is the local fake one; every account, bill and run is invented. `next
// start` runs the skeleton profile, whose rule library holds no launch load, so the promotion is
// refused before its gate is read (NOT_FOUND); the ordered `no-real-bills` shortfall list is
// covered in-process in tests/unit/test-set-quality/routes/bolt26.test.ts. No residency decision
// is ever recorded here (a test set-up decision is refused in production, NFR7.12).
import { expect, test, type Page } from "@playwright/test";
import { CLIENT_ADDRESS_HEADER, FAKE_PROVIDER } from "../../../playwright.config";

const OPS = "synthetic-e2e-ops";
const SUPPORT = "synthetic-e2e-support";
const CAL_01 = "chk_cal-01";

async function ownAddress(page: Page) {
  const n = Math.floor(Math.random() * 250) + 1;
  const m = Math.floor(Math.random() * 250) + 1;
  await page.context().setExtraHTTPHeaders({ [CLIENT_ADDRESS_HEADER]: `198.19.${n}.${m}` });
}

async function signIn(page: Page, subject: string) {
  const set = await page.request.post(`${FAKE_PROVIDER}/_control`, {
    data: { subject, amr: ["pwd", "mfa"], authAgeSeconds: 5 },
  });
  expect(set.ok()).toBe(true);
  await page.goto("/internal/api/auth/sign-in?returnTo=/internal");
  expect(new URL(page.url()).pathname).toBe("/internal");
}

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** A made-up ID with the given prefix, new on every run so the two projects never collide. */
function syntheticId(prefix: string): string {
  const pick = () => ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
  return `${prefix}_${Array.from({ length: 22 }, pick).join("")}`;
}

/** A made-up answer-key fingerprint: 64 hex digits. */
function fingerprint(): string {
  return Array.from({ length: 64 }, () => Math.floor(Math.random() * 16).toString(16)).join("");
}

const COVERAGE = {
  documentFormat: "pdf",
  captureQuality: "digital",
  indianState: "kerala",
  hospitalType: "private",
  procedureType: "appendectomy",
  billType: "final",
  hasDischargeSummary: true,
};

/** A made-up C5 result file naming one synthetic bill (scores and IDs only). */
function c5File(testBillId: string) {
  return {
    schemaVersion: 1,
    runId: `run-e2e-${syntheticId("r").slice(2, 14)}`,
    ranAt: new Date(Date.now() - 60_000).toISOString(),
    readerName: "synthetic-reader",
    readerVersion: "1.0.0",
    promptOrModelVersion: "p1",
    ruleLibraryVersion: "1.2026-01-01",
    referenceDataVersions: { nppa: "2026-11" },
    serviceApproved: false,
    perBill: [{ testBillId, lineAccuracy: 0.97, format: "pdf" }],
    lineAccuracyPdf: 0.97,
    lineAccuracyPhoto: 0.91,
    perCheck: [
      {
        checkId: CAL_01,
        billsWithError: 9,
        billsWithout: 29,
        precision: 0.8,
        missedIssueRate: 0.1,
      },
    ],
    coverage: {
      byState: { kerala: 1 },
      byHospitalType: { private: 1 },
      byProcedure: { appendectomy: 1 },
      byFormat: { pdf: 1 },
      byCaptureQuality: { digital: 1 },
    },
  };
}

/** Registers a synthetic bill through the route and answers its ID. */
async function syntheticBill(page: Page, origin: string): Promise<string> {
  const testBillId = syntheticId("tbl");
  const registered = await page.request.post("/internal/api/test-bills", {
    headers: { Origin: origin },
    data: {
      source: "synthetic",
      testBillId,
      coverage: COVERAGE,
      answerKey: { fingerprint: fingerprint(), generatorVersion: "accuracy-gen-1" },
    },
  });
  expect(registered.status()).toBe(201);
  return testBillId;
}

test.beforeEach(async ({ page }) => {
  await ownAddress(page);
});

test("the Bolt 26 routes are refused signed out and were not prerendered", async ({ page }) => {
  for (const path of [
    "/internal/api/accuracy-runs",
    "/internal/api/promotions",
    "/internal/api/dashboard",
  ]) {
    const answer = await page.request.get(path);
    expect(answer.status()).toBe(401);
    expect(await answer.json()).toMatchObject({ code: "NOT_SIGNED_IN" });
    expect(answer.headers()["cache-control"]).toBe("no-store");
    expect(answer.headers()["x-nextjs-cache"]).toBeUndefined();
  }
});

test("a synthetic C5 file is imported and read back; a second import is refused", async ({
  page,
}) => {
  await signIn(page, OPS);
  const origin = new URL(page.url()).origin;
  const file = c5File(await syntheticBill(page, origin));
  const foreign = await page.request.post("/internal/api/accuracy-runs", {
    headers: { Origin: "https://attacker.example" },
    data: file,
  });
  expect(foreign.status()).toBe(403);
  expect(await foreign.json()).toMatchObject({ code: "ORIGIN_REJECTED" });
  const imported = await page.request.post("/internal/api/accuracy-runs", {
    headers: { Origin: origin },
    data: file,
  });
  expect(imported.status()).toBe(201);
  expect(imported.headers()["cache-control"]).toBe("no-store");
  const { accuracyRunId } = (await imported.json()) as { accuracyRunId: string };
  expect(accuracyRunId).toMatch(/^arn_/);
  const again = await page.request.post("/internal/api/accuracy-runs", {
    headers: { Origin: origin },
    data: file,
  });
  expect(await again.json()).toMatchObject({ code: "ALREADY_IMPORTED" });
  const read = await page.request.get(`/internal/api/accuracy-runs/${accuracyRunId}`);
  expect(read.status()).toBe(200);
  expect(read.headers()["cache-control"]).toBe("no-store");
  expect(await read.json()).toMatchObject({ accuracyRunId, runId: file.runId, realBills: 0 });
});

test("a promotion of a synthetic-only run is refused and writes no record", async ({ page }) => {
  await signIn(page, OPS);
  const origin = new URL(page.url()).origin;
  const file = c5File(await syntheticBill(page, origin));
  const imported = await page.request.post("/internal/api/accuracy-runs", {
    headers: { Origin: origin },
    data: file,
  });
  const { accuracyRunId } = (await imported.json()) as { accuracyRunId: string };
  const refused = await page.request.post("/internal/api/promotions", {
    headers: { Origin: origin },
    data: { checkId: CAL_01, accuracyRunId },
  });
  // The skeleton library holds no launch load, so the check has no stored row (NOT_FOUND) until
  // an internal-ui spec has started the library and run the declaration sync (internal-ui Group 2
  // record maker); then the gate refuses the synthetic-only run (PROMOTION_GATE_FAILED).
  expect([404, 422]).toContain(refused.status());
  expect(refused.headers()["cache-control"]).toBe("no-store");
  const { code } = (await refused.json()) as { code: string };
  expect(code).toBe(refused.status() === 404 ? "NOT_FOUND" : "PROMOTION_GATE_FAILED");
  const list = await page.request.get("/internal/api/promotions");
  expect(list.status()).toBe(200);
  const { promotions } = (await list.json()) as { promotions: { accuracyRunId: string }[] };
  expect(promotions.filter((p) => p.accuracyRunId === accuracyRunId)).toEqual([]);
});

test("the dashboard answers with ratings or ratings unavailable, never cached", async ({
  page,
}) => {
  await signIn(page, SUPPORT);
  const refused = await page.request.get("/internal/api/dashboard");
  expect(refused.status()).toBe(403);
  expect(refused.headers()["cache-control"]).toBe("no-store");
  await signIn(page, OPS);
  const answer = await page.request.get("/internal/api/dashboard");
  expect(answer.status()).toBe(200);
  expect(answer.headers()["cache-control"]).toBe("no-store");
  expect(answer.headers()["x-nextjs-cache"]).toBeUndefined();
  const view = (await answer.json()) as { state: string; ratings: { state: string } };
  expect(["no-run-yet", "runs"]).toContain(view.state);
  expect(["available", "unavailable"]).toContain(view.ratings.state);
});

test("an export start is refused while no residency decision is in force", async ({ page }) => {
  await signIn(page, OPS);
  const origin = new URL(page.url()).origin;
  const answer = await page.request.post("/internal/api/exports", {
    headers: { Origin: origin },
    data: { testBillIds: [syntheticId("tbl")] },
  });
  expect(answer.status()).toBe(409);
  expect(await answer.json()).toMatchObject({ code: "REAL_BILLS_NOT_ALLOWED" });
  expect(answer.headers()["cache-control"]).toBe("no-store");
  const status = await page.request.get(`/internal/api/exports/${syntheticId("exp")}`);
  expect(status.status()).toBe(404);
  expect(status.headers()["cache-control"]).toBe("no-store");
});

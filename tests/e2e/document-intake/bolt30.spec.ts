// document-intake Group 4 checks on the production build (code-generation Step 62; Bolt 30; US2.7,
// US2.9, US7.5): a synthetic summary-only bill, read through the case-processing stand-in, adds the
// itemised bill as missing; a failed read followed by its release leaves the file released with no
// bytes; Discard deletes everything; and the beta and probe routes answer as built (no beta, no
// probe token on this server). Only synthetic fixtures are sent.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type APIRequestContext, type APIResponse } from "@playwright/test";
import { INTAKE_BASE_URL } from "../../../playwright.config";
import { TEXT_VERSIONS } from "@/text/catalogue";

const CONSENT_VERSIONS = {
  noticeVersion: TEXT_VERSIONS.notice,
  consentWordingVersion: TEXT_VERSIONS.consentWording,
} as const;

const ORIGIN = { Origin: INTAKE_BASE_URL };
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const fixture = (name: string) =>
  readFileSync(path.join(__dirname, "..", "..", "fixtures", "synthetic", name));
const BILL = fixture("skeleton-bill.pdf");
const FAILING = fixture("skeleton-bill-fail.pdf");

function expectUncached(response: APIResponse) {
  expect(response.headers()["cache-control"]).toBe("no-store");
  expect(response.headers()["x-nextjs-cache"]).toBeUndefined();
}

async function openSession(request: APIRequestContext): Promise<void> {
  expect((await request.post("/api/session", { headers: ORIGIN })).status()).toBe(201);
  expect(
    (
      await request.post("/api/consent", {
        headers: ORIGIN,
        data: { noticeShown: true, processingConsent: true, ...CONSENT_VERSIONS },
      })
    ).status(),
  ).toBe(204);
  expect(
    (
      await request.post("/api/declaration", {
        headers: ORIGIN,
        data: { relationship: "self", authorisedToShare: true },
      })
    ).status(),
  ).toBe(204);
  expect(
    (
      await request.put("/api/case/bill-stage", {
        headers: ORIGIN,
        data: { billStage: "at-discharge" },
      })
    ).status(),
  ).toBe(204);
}

async function uploaded(request: APIRequestContext, file: Uint8Array): Promise<string> {
  const announced = await request.post("/api/uploads", {
    headers: ORIGIN,
    data: {
      fileName: "bill.pdf",
      sizeBytes: file.byteLength,
      sha256: sha256(file),
      mediaType: "application/pdf",
      groupingKey: "g1",
    },
  });
  expect(announced.status()).toBe(201);
  const fileId = (await announced.json()).fileId as string;
  const sent = await request.patch(`/api/uploads/${fileId}`, {
    headers: { ...ORIGIN, "Upload-Offset": "0", "Content-Type": "application/octet-stream" },
    data: Buffer.from(file),
  });
  expect(sent.status()).toBe(204);
  expect(
    (await request.post(`/api/uploads/${fileId}/complete`, { headers: ORIGIN })).status(),
  ).toBe(200);
  return fileId;
}

async function processed(request: APIRequestContext) {
  expect((await request.post("/api/processing", { headers: ORIGIN })).status()).toBe(202);
  await expect
    .poll(async () => (await (await request.get("/api/progress")).json()).jobState, {
      timeout: 30_000,
    })
    .toBe("completed");
  return (await request.get("/api/progress")).json();
}

test.describe("document-intake Bolt 30 on the production build", () => {
  let request: APIRequestContext;

  test.beforeEach(async ({ playwright }) => {
    request = await playwright.request.newContext({ baseURL: INTAKE_BASE_URL });
    await openSession(request);
  });

  test.afterEach(async () => {
    await request.delete("/api/session", { headers: ORIGIN });
    await request.dispose();
  });

  test("a summary-only bill adds the itemised bill as missing (S19)", async () => {
    const fileId = await uploaded(request, BILL);
    const typed = await request.put(`/api/uploads/${fileId}/type`, {
      headers: ORIGIN,
      data: { documentType: "summary-bill" },
    });
    expect(typed.status()).toBe(204);
    await processed(request);
    const checklist = await request.get("/api/checklist");
    expectUncached(checklist);
    const body = await checklist.json();
    expect(body.missing).toContain("itemised-bill");
    expect(body.pagePrompts).toEqual(
      expect.arrayContaining([expect.objectContaining({ prompt: "summary-bill", fileId })]),
    );
  });

  test("a failed read followed by its release leaves the file released (S22)", async () => {
    const fileId = await uploaded(request, FAILING);
    const progress = await processed(request);
    expect(progress.failedPages).toBeGreaterThan(0);
    const { files } = await (await request.get("/api/uploads")).json();
    expect(files).toEqual([expect.objectContaining({ fileId, uploadState: "released" })]);
    const { pagePrompts } = await (await request.get("/api/checklist")).json();
    expect(pagePrompts.map((p: { prompt: string }) => p.prompt)).toContain("read-failed");
  });

  test("Discard deletes everything, and the old cookie is no longer a session", async ({
    playwright,
  }) => {
    await uploaded(request, BILL);
    const discarded = await request.delete("/api/session", { headers: ORIGIN });
    expect(discarded.status()).toBe(202);
    expect((await request.get("/api/uploads")).status()).toBe(401);
    const fresh = await playwright.request.newContext({ baseURL: INTAKE_BASE_URL });
    try {
      await openSession(fresh);
      const { files } = await (await fresh.get("/api/uploads")).json();
      expect(files).toEqual([]);
    } finally {
      await fresh.delete("/api/session", { headers: ORIGIN });
      await fresh.dispose();
    }
  });

  test("the beta routes answer no codes and refuse a foreign Origin", async () => {
    const codes = await request.get("/api/beta/reference-codes");
    expect(codes.status()).toBe(200);
    expectUncached(codes);
    expect(await codes.json()).toEqual({ referenceCodes: [] });
    const foreign = await request.post("/api/beta/reference-codes/shown", {
      headers: { Origin: "https://attacker.example" },
      data: { referenceCodes: ["SYN0000001"] },
    });
    expect(foreign.status()).toBe(403);
  });

  test("the probe route answers 404 when no probe token is configured", async ({ playwright }) => {
    const anonymous = await playwright.request.newContext({ baseURL: INTAKE_BASE_URL });
    try {
      const probe = await anonymous.post("/api/probe/session", {
        headers: { ...ORIGIN, "X-Probe-Token": "a".repeat(43) },
      });
      expect(probe.status()).toBe(404);
      expectUncached(probe);
      expect(probe.headers()["set-cookie"]).toBeUndefined();
    } finally {
      await anonymous.dispose();
    }
  });
});

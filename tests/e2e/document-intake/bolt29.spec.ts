// document-intake Group 3 checks on the production build (code-generation Step 50; Bolt 29; US2.5,
// US2.6): a synthetic protected PDF unlocked after four wrong passwords, and the Bolt 29 demo, a
// synthetic 7-page bill sent without page 3, read and then named in the checklist. The server on
// INTAKE_BASE_URL wires the unit with the child-process renderer (the default since Step 50). Only
// synthetic fixtures and made-up passwords are sent.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test, type APIRequestContext, type APIResponse } from "@playwright/test";
import { INTAKE_BASE_URL } from "../../../playwright.config";
import { ROUTE_USER_PASSWORD, textPdf } from "../../../scripts/document-intake/make-fixtures";
import { TEXT_VERSIONS } from "@/text/catalogue";

const CONSENT_VERSIONS = {
  noticeVersion: TEXT_VERSIONS.notice,
  consentWordingVersion: TEXT_VERSIONS.consentWording,
} as const;

const ORIGIN = { Origin: INTAKE_BASE_URL };
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const PROTECTED = readFileSync(
  path.join(
    __dirname,
    "..",
    "..",
    "fixtures",
    "synthetic",
    "document-intake",
    "active-content-2-pages-encrypted.pdf",
  ),
);
const WRONG = ["synthetic-wrong-1", "synthetic-wrong-2", "synthetic-wrong-3", "synthetic-wrong-4"];

function expectUncached(response: APIResponse) {
  const headers = response.headers();
  expect(headers["cache-control"]).toBe("no-store");
  expect(headers["x-nextjs-cache"]).toBeUndefined();
}

/** A session with both gates passed and the bill stage answered, in its own context. */
async function openSession(request: APIRequestContext): Promise<void> {
  expect((await request.post("/api/session", { headers: ORIGIN })).status()).toBe(201);
  const consent = await request.post("/api/consent", {
    headers: ORIGIN,
    data: { noticeShown: true, processingConsent: true, ...CONSENT_VERSIONS },
  });
  expect(consent.status()).toBe(204);
  const declared = await request.post("/api/declaration", {
    headers: ORIGIN,
    data: { relationship: "self", authorisedToShare: true },
  });
  expect(declared.status()).toBe(204);
  const staged = await request.put("/api/case/bill-stage", {
    headers: ORIGIN,
    data: { billStage: "at-discharge" },
  });
  expect(staged.status()).toBe(204);
}

/** Announces and sends a file in one chunk (every file here is under 4 MiB), then completes it. */
async function uploaded(request: APIRequestContext, file: Uint8Array, fileName: string) {
  const announced = await request.post("/api/uploads", {
    headers: ORIGIN,
    data: {
      fileName,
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
  const done = await request.post(`/api/uploads/${fileId}/complete`, { headers: ORIGIN });
  return { fileId, done };
}

test.describe("document-intake Bolt 29 on the production build", () => {
  let request: APIRequestContext;

  test.beforeEach(async ({ playwright }) => {
    request = await playwright.request.newContext({ baseURL: INTAKE_BASE_URL });
    await openSession(request);
  });

  test.afterEach(async () => {
    await request.delete("/api/session", { headers: ORIGIN });
    await request.dispose();
  });

  test("a protected PDF: four wrong passwords count down, then the right one unlocks it", async () => {
    const { fileId, done } = await uploaded(request, PROTECTED, "statement.pdf");
    expect(done.status()).toBe(422);
    expect((await done.json()).code).toBe("PASSWORD_REQUIRED");

    const left: number[] = [];
    for (const password of WRONG) {
      const answer = await request.post(`/api/uploads/${fileId}/password`, {
        headers: ORIGIN,
        data: { password },
      });
      expect(answer.status()).toBe(422);
      expectUncached(answer);
      const text = await answer.text();
      expect(text).not.toContain(password);
      const body = JSON.parse(text) as { code: string; attemptsLeft: number };
      expect(body.code).toBe("PASSWORD_WRONG");
      left.push(body.attemptsLeft);
    }
    expect(left).toEqual([4, 3, 2, 1]);

    const unlocked = await request.post(`/api/uploads/${fileId}/password`, {
      headers: ORIGIN,
      data: { password: ROUTE_USER_PASSWORD },
    });
    expect(unlocked.status()).toBe(204);
    expectUncached(unlocked);
    const { files } = await (await request.get("/api/uploads")).json();
    expect(files[0]).toMatchObject({
      fileId,
      uploadState: "complete",
      pageCount: 2,
      passwordProtected: true,
    });
  });

  test("a foreign Origin is refused on the password and skip routes", async () => {
    const foreign = { Origin: "https://attacker.example" };
    const password = await request.post(`/api/uploads/fil_${"F".repeat(22)}/password`, {
      headers: foreign,
      data: { password: "synthetic-x" },
    });
    const skip = await request.post(`/api/pages/pag_${"P".repeat(22)}/skip`, { headers: foreign });
    expect([password.status(), skip.status()]).toEqual([403, 403]);
  });

  test("a 7-page bill sent without page 3: the checklist names page 3 (the Bolt 29 demo)", async () => {
    const bill = textPdf(6, { order: [1, 2, 4, 5, 6, 7], total: 7 });
    const { done } = await uploaded(request, bill, "bill.pdf");
    expect(done.status()).toBe(200);
    expect((await request.post("/api/processing", { headers: ORIGIN })).status()).toBe(202);
    await expect
      .poll(async () => (await (await request.get("/api/progress")).json()).jobState, {
        timeout: 30_000,
      })
      .toBe("completed");
    const checklist = await request.get("/api/checklist");
    expect(checklist.status()).toBe(200);
    expectUncached(checklist);
    const { pagePrompts } = await checklist.json();
    expect(pagePrompts).toEqual([
      expect.objectContaining({ prompt: "missing-page", missingPageNumbers: [3] }),
    ]);
  });
});

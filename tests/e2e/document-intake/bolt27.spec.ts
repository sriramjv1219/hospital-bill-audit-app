// document-intake Group 1 route checks on the production build (code-generation Step 23;
// Bolt 27; US2.11, US2.1, US2.3): the server on INTAKE_BASE_URL (the skeleton server since Step 64) wires the unit's in-memory
// profile with the child-process renderer. Only synthetic fixtures and made-up bytes are sent.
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
const CHUNK = 4_194_304;
const fixture = (name: string) =>
  readFileSync(path.join(__dirname, "..", "..", "fixtures", "synthetic", "document-intake", name));
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const madeUp = (size: number, seed: number) => {
  const bytes = Buffer.alloc(size);
  for (let i = 0; i < size; i += 1) bytes[i] = (i * 31 + seed * 17) & 0xff;
  bytes.write("%PDF-1.7\n", 0, "latin1");
  return bytes;
};

function expectUncached(response: APIResponse) {
  const headers = response.headers();
  expect(headers["cache-control"]).toBe("no-store");
  expect(headers["x-nextjs-cache"]).toBeUndefined();
  expect(headers["age"]).toBeUndefined();
}

/** A session with both gates passed, in its own request context (its own cookie). */
async function openSession(request: APIRequestContext): Promise<void> {
  const started = await request.post("/api/session", { headers: ORIGIN });
  expect(started.status()).toBe(201);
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
}

const setStage = (request: APIRequestContext, billStage: string) =>
  request.put("/api/case/bill-stage", { headers: ORIGIN, data: { billStage } });

const announce = (
  request: APIRequestContext,
  file: Uint8Array,
  fileName: string,
  groupingKey = "g1",
) =>
  request.post("/api/uploads", {
    headers: ORIGIN,
    data: {
      fileName,
      sizeBytes: file.byteLength,
      sha256: sha256(file),
      mediaType: "application/octet-stream",
      groupingKey,
    },
  });

async function send(
  request: APIRequestContext,
  fileId: string,
  file: Buffer,
): Promise<APIResponse> {
  let last: APIResponse | undefined;
  for (let offset = 0; offset < file.byteLength; offset += CHUNK) {
    last = await request.patch(`/api/uploads/${fileId}`, {
      headers: {
        ...ORIGIN,
        "Upload-Offset": String(offset),
        "Content-Type": "application/octet-stream",
      },
      data: file.subarray(offset, offset + CHUNK),
    });
    if (last.status() !== 204) return last;
  }
  return last!;
}

test.describe("document-intake Bolt 27 on the production build", () => {
  let request: APIRequestContext;

  test.beforeEach(async ({ playwright }) => {
    request = await playwright.request.newContext({ baseURL: INTAKE_BASE_URL });
    await openSession(request);
  });

  test.afterEach(async () => {
    await request.delete("/api/session", { headers: ORIGIN });
    await request.dispose();
  });

  test("the bill stage is answered, changed and read back", async () => {
    const before = await announce(request, madeUp(100, 1), "a.pdf");
    expect(before.status()).toBe(409);
    expect((await before.json()).code).toBe("BILL_STAGE_REQUIRED");
    expect((await setStage(request, "still-in-hospital")).status()).toBe(204);
    const first = await request.get("/api/checklist");
    expectUncached(first);
    expect((await first.json()).billStage).toBe("still-in-hospital");
    expect((await setStage(request, "at-discharge")).status()).toBe(204);
    expect((await (await request.get("/api/checklist")).json()).billStage).toBe("at-discharge");
  });

  test("a synthetic 12-page PDF and a photo are announced, sent in chunks and completed", async () => {
    await setStage(request, "at-discharge");
    const pdf = fixture("final-bill-12-pages.pdf");
    const photo = fixture("photo.png");
    for (const [file, name, key] of [
      [pdf, "scan.pdf", "g1"],
      [photo, "IMG_0001.png", "cam"],
    ] as const) {
      const announced = await announce(request, file, name, key);
      expect(announced.status()).toBe(201);
      const { fileId } = await announced.json();
      expect((await send(request, fileId, file)).status()).toBe(204);
      const done = await request.post(`/api/uploads/${fileId}/complete`, { headers: ORIGIN });
      expect(done.status()).toBe(200);
      expectUncached(done);
    }
    const listed = await request.get("/api/uploads");
    expectUncached(listed);
    const { files } = await listed.json();
    expect(files).toHaveLength(2);
    expect(files[0]).toMatchObject({
      uploadState: "complete",
      pageCount: 12,
      documentType: "final-bill",
      typeSource: "pdf-words",
    });
    expect(files[1]).toMatchObject({ uploadState: "complete", pageCount: 1 });
    expect(JSON.stringify(files)).not.toContain("scan.pdf");
  });

  test("the 21st file is refused with the limit named (the Bolt 27 demo)", async () => {
    await setStage(request, "at-discharge");
    for (let i = 0; i < 20; i += 1) {
      expect((await announce(request, madeUp(200, i + 1), `f${i}.pdf`)).status()).toBe(201);
    }
    const refused = await announce(request, madeUp(200, 99), "f21.pdf");
    expect(refused.status()).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "LIMIT_FILES", limit: 20 });
    const { files } = await (await request.get("/api/uploads")).json();
    expect(files).toHaveLength(20);
  });

  test("a 25,000,001-byte file is refused at announce", async () => {
    await setStage(request, "at-discharge");
    const refused = await request.post("/api/uploads", {
      headers: ORIGIN,
      data: {
        fileName: "big.pdf",
        sizeBytes: 25_000_001,
        sha256: "0".repeat(64),
        mediaType: "application/pdf",
        groupingKey: "g1",
      },
    });
    expect(refused.status()).toBe(409);
    expect(await refused.json()).toMatchObject({ code: "LIMIT_FILE_SIZE", limit: 25_000_000 });
  });

  test("a renamed .docx is refused on its first chunk", async () => {
    await setStage(request, "at-discharge");
    const docx = fixture("renamed-document.docx");
    const announced = await announce(request, docx, "bill.pdf");
    expect(announced.status()).toBe(201);
    const { fileId } = await announced.json();
    const refused = await send(request, fileId, docx);
    expect(refused.status()).toBe(415);
    expect((await refused.json()).code).toBe("UNSUPPORTED_FORMAT");
    const { files } = await (await request.get("/api/uploads")).json();
    expect(files[0]).toMatchObject({ uploadState: "refused", refusalCode: "UNSUPPORTED_FORMAT" });
  });

  test("a foreign Origin is refused with 403 on every state-changing upload route", async () => {
    const foreign = { Origin: "https://elsewhere.example" };
    const fileId = `fil_${"F".repeat(22)}`;
    for (const response of [
      await request.put("/api/case/bill-stage", {
        headers: foreign,
        data: { billStage: "at-discharge" },
      }),
      await request.post("/api/uploads", { headers: foreign, data: {} }),
      await request.patch(`/api/uploads/${fileId}`, {
        headers: { ...foreign, "Upload-Offset": "0" },
        data: Buffer.from("x"),
      }),
      await request.delete(`/api/uploads/${fileId}`, { headers: foreign }),
      await request.post(`/api/uploads/${fileId}/complete`, { headers: foreign }),
    ]) {
      expect(response.status()).toBe(403);
      expectUncached(response);
    }
  });
});

// document-intake Group 2 route checks on the production build (code-generation Step 37; Bolt 28;
// US2.10, US2.4): the server on INTAKE_BASE_URL (the skeleton server since Step 64) wires the unit's in-memory profile with the
// child-process renderer. Only synthetic fixtures and made-up bytes are sent.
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
/** Where the Bolt 28 demo drops the stream: after three chunks, 12 MB of 20 MB. */
const DROP_AT = 12_582_912;
const TWENTY_MB = 20_971_520;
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

async function announce(
  request: APIRequestContext,
  file: Uint8Array,
  fileName: string,
  groupingKey = "g1",
): Promise<string> {
  const announced = await request.post("/api/uploads", {
    headers: ORIGIN,
    data: {
      fileName,
      sizeBytes: file.byteLength,
      sha256: sha256(file),
      mediaType: "application/octet-stream",
      groupingKey,
    },
  });
  expect(announced.status()).toBe(201);
  return (await announced.json()).fileId as string;
}

const chunk = (request: APIRequestContext, fileId: string, file: Buffer, offset: number) =>
  request.patch(`/api/uploads/${fileId}`, {
    headers: {
      ...ORIGIN,
      "Upload-Offset": String(offset),
      "Content-Type": "application/octet-stream",
    },
    data: file.subarray(offset, offset + CHUNK),
  });

/** Sends the chunks of `file` from `from` up to (not including) `until`. */
async function sendRange(
  request: APIRequestContext,
  fileId: string,
  file: Buffer,
  from: number,
  until = file.byteLength,
) {
  for (let offset = from; offset < until; offset += CHUNK) {
    const sent = await chunk(request, fileId, file, offset);
    expect(sent.status()).toBe(204);
  }
}

test.describe("document-intake Bolt 28 on the production build", () => {
  let request: APIRequestContext;

  test.beforeEach(async ({ playwright }) => {
    request = await playwright.request.newContext({ baseURL: INTAKE_BASE_URL });
    await openSession(request);
  });

  test.afterEach(async () => {
    await request.delete("/api/session", { headers: ORIGIN });
    await request.dispose();
  });

  test("a drop at 12 MB of 20 MB resumes from HEAD after a reload (the Bolt 28 demo)", async ({
    playwright,
  }) => {
    const file = madeUp(TWENTY_MB, 28);
    const fileId = await announce(request, file, "big-scan.pdf");
    await sendRange(request, fileId, file, 0, DROP_AT);

    // The connection drops: the page is reloaded and knows only its session cookie.
    const cookies = await request.storageState();
    await request.dispose();
    request = await playwright.request.newContext({
      baseURL: INTAKE_BASE_URL,
      storageState: cookies,
    });

    const offset = await request.head(`/api/uploads/${fileId}`);
    expect(offset.status()).toBe(200);
    expectUncached(offset);
    expect(offset.headers()["upload-offset"]).toBe(String(DROP_AT));
    const { files } = await (await request.get("/api/uploads")).json();
    expect(files[0]).toMatchObject({ fileId, receivedBytes: DROP_AT, sizeBytes: TWENTY_MB });
    expect(JSON.stringify(files)).not.toContain("big-scan");

    // A chunk sent again from 0 is refused; the upload goes on from the offset answered.
    const stale = await chunk(request, fileId, file, 0);
    expect(stale.status()).toBe(409);
    expect((await stale.json()).code).toBe("UPLOAD_OFFSET_MISMATCH");
    await sendRange(request, fileId, file, DROP_AT);
    const after = await request.head(`/api/uploads/${fileId}`);
    expect(after.headers()["upload-offset"]).toBe(String(TWENTY_MB));

    // Every byte arrived intact: the completion is not refused for its checksum or offset.
    const done = await request.post(`/api/uploads/${fileId}/complete`, { headers: ORIGIN });
    expectUncached(done);
    if (done.status() !== 200) {
      expect(["CHECKSUM_MISMATCH", "UPLOAD_OFFSET_MISMATCH"]).not.toContain(
        (await done.json()).code,
      );
    }
  });

  test("a type correction with scope document sets every photo of the document", async () => {
    const photos = [fixture("photo.png"), fixture("photo.webp")];
    const ids: string[] = [];
    for (const [i, photo] of photos.entries()) {
      const fileId = await announce(request, photo, `IMG_000${i}.img`, "cam");
      await sendRange(request, fileId, photo, 0);
      const done = await request.post(`/api/uploads/${fileId}/complete`, { headers: ORIGIN });
      expect(done.status()).toBe(200);
      ids.push(fileId);
    }
    const set = await request.put(`/api/uploads/${ids[1]}/type`, {
      headers: ORIGIN,
      data: { documentType: "pharmacy-bill", scope: "document" },
    });
    expect(set.status()).toBe(204);
    expectUncached(set);
    const listed = await request.get("/api/uploads");
    expectUncached(listed);
    const { files } = await listed.json();
    expect(
      files.map((f: Record<string, unknown>) => [f.fileId, f.documentType, f.typeSource]),
    ).toEqual([
      [ids[0], "pharmacy-bill", "family"],
      [ids[1], "pharmacy-bill", "family"],
    ]);
    expect(new Set(files.map((f: Record<string, unknown>) => f.documentId)).size).toBe(1);

    const kept = await request.post(`/api/uploads/${ids[0]}/keep`, { headers: ORIGIN });
    expect(kept.status()).toBe(204);
  });

  test("a foreign Origin is refused with 403 on the type and keep routes", async () => {
    const foreign = { Origin: "https://elsewhere.example" };
    const fileId = `fil_${"F".repeat(22)}`;
    for (const response of [
      await request.put(`/api/uploads/${fileId}/type`, {
        headers: foreign,
        data: { documentType: "final-bill" },
      }),
      await request.post(`/api/uploads/${fileId}/keep`, { headers: foreign }),
    ]) {
      expect(response.status()).toBe(403);
      expectUncached(response);
    }
  });
});

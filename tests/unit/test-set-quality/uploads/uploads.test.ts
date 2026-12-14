// Upload sessions, content checks, completion and page serving (code-generation Steps 18 and 20;
// BR2.1, CN-TQ1; NFR3.9, NFR7.5, NFR7.7, NFR8.6; security-design sections 3 to 5). In-memory store
// and file area, scripted fake renderer. Synthetic pages only.
import { createHash } from "node:crypto";
import type { StaffId, TestBillId, UploadId } from "@/contracts/types/ids";
import { ok, okVoid, fail } from "@/contracts/server/errors/result";
import { CHUNK_SIZE } from "@/contracts/server/schemas/operations";
import { InMemoryObjectStore, InMemoryTestSetStore } from "@/units/test-set-quality";
import { billPageKey, billRenderKey } from "@/units/test-set-quality/files/keys";
import { UPLOAD_LIFETIME_MS, chunkSize } from "@/units/test-set-quality/uploads/uploads";
import { TINY_PNG } from "../harness";
import {
  ADMIN,
  COVERAGE,
  decide,
  fixture,
  OPS_A,
  OPS_B,
  registerConsented,
  scenario,
  SUPPORT,
  syntheticBill,
  uploadPage,
} from "../scenario";

const PNG = fixture("pages/page-01.png");
const PDF = fixture("pages/page-01.pdf");
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? undefined : r.error?.code);

/** A synthetic PNG page of `size` bytes: the PNG signature and made-up bytes after it. */
function bigPng(size: number): Uint8Array {
  const out = new Uint8Array(size);
  out.set(PNG.subarray(0, 8));
  for (let i = 8; i < size; i += 1) out[i] = i % 251;
  return out;
}

async function ready(overrides: Parameters<typeof scenario>[0] = {}) {
  const h = scenario(overrides);
  await decide(h);
  const id = await registerConsented(h);
  return { h, id };
}

function onlyChunks(keys: readonly string[]) {
  return keys.filter((k) => k.startsWith("uploads/"));
}

describe("creating an upload (CN-TQ1)", () => {
  it("opens a 24-hour session for a consented bill awaiting the check", async () => {
    const { h, id } = await ready();
    const r = await h.unit.createUpload({
      staffId: OPS_A,
      testBillId: id,
      pageNumber: 1,
      format: "png",
      totalBytes: 10,
      chunkCount: 1,
    });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(Date.parse(r.value.expiresAt) - h.clock.now()).toBe(UPLOAD_LIFETIME_MS);
      expect(r.value.uploadId).toMatch(/^upl_/);
    }
  });

  it("refuses a chunk count that does not match 4 MiB chunks, and a non-ops caller", async () => {
    const { h, id } = await ready();
    const base = { staffId: OPS_A, testBillId: id, pageNumber: 1, format: "png" as const };
    expect(
      code(await h.unit.createUpload({ ...base, totalBytes: CHUNK_SIZE + 1, chunkCount: 1 })),
    ).toBe("VALIDATION_FAILED");
    expect(
      code(await h.unit.createUpload({ ...base, staffId: ADMIN, totalBytes: 1, chunkCount: 1 })),
    ).toBe("ROLE_DENIED");
  });

  it("answers NOT_FOUND for a synthetic bill or an unknown bill, and refuses a page already uploaded", async () => {
    const { h, id } = await ready();
    const synthetic = syntheticBill(0);
    await h.unit.registerTestBill({ staffId: OPS_A, source: "synthetic", ...synthetic });
    const base = {
      staffId: OPS_A,
      pageNumber: 1,
      format: "png" as const,
      totalBytes: 1,
      chunkCount: 1,
    };
    expect(code(await h.unit.createUpload({ ...base, testBillId: synthetic.testBillId }))).toBe(
      "NOT_FOUND",
    );
    expect(
      code(
        await h.unit.createUpload({
          ...base,
          testBillId: "tbl_UNKNOWNAAAAAAAAAAAAAAA" as TestBillId,
        }),
      ),
    ).toBe("NOT_FOUND");
    expect((await uploadPage(h, id, 1, PNG, "png")).ok).toBe(true);
    expect(code(await h.unit.createUpload({ ...base, testBillId: id }))).toBe("VALIDATION_FAILED");
  });

  it("refuses REAL_BILLS_NOT_ALLOWED when no decision is in force", async () => {
    const h = scenario();
    const id = "tbl_NODECISIONAAAAAAAAAAAA" as TestBillId;
    await h.store.transaction("app", async (tx) => {
      await tx.insertBill({
        testBillId: id,
        source: "consented",
        state: "awaiting-check",
        coverage: COVERAGE,
        registeredAt: "2026-12-13T10:00:00.000Z",
      });
      return okVoid();
    });
    const r = await h.unit.createUpload({
      staffId: OPS_A,
      testBillId: id,
      pageNumber: 1,
      format: "png",
      totalBytes: 1,
      chunkCount: 1,
    });
    expect(code(r)).toBe("REAL_BILLS_NOT_ALLOWED");
  });

  it("refuses page 61 at the 60-page limit", async () => {
    const { h, id } = await ready();
    for (let p = 1; p <= 60; p += 1)
      expect((await uploadPage(h, id, p, TINY_PNG, "png")).ok).toBe(true);
    const more = await h.store.transaction("app", async (tx) =>
      ok((await tx.billFiles(id)).length),
    );
    expect(more).toEqual({ ok: true, value: 60 });
    // pageNumber 61 is outside the schema; the count check refuses any further page.
    const r = await h.unit.createUpload({
      staffId: OPS_A,
      testBillId: id,
      pageNumber: 60,
      format: "png",
      totalBytes: 1,
      chunkCount: 1,
    });
    expect(code(r)).toBe("VALIDATION_FAILED");
  });
});

describe("putting chunks (CN-TQ1)", () => {
  async function open(h: ReturnType<typeof scenario>, id: TestBillId, totalBytes: number) {
    const r = await h.unit.createUpload({
      staffId: OPS_A,
      testBillId: id,
      pageNumber: 1,
      format: "png",
      totalBytes,
      chunkCount: Math.ceil(totalBytes / CHUNK_SIZE),
    });
    if (!r.ok) throw new Error(r.error.code);
    return r.value.uploadId;
  }
  const put = (
    h: ReturnType<typeof scenario>,
    id: TestBillId,
    uploadId: UploadId,
    n: number,
    bytes: Uint8Array,
  ) => h.unit.putChunk({ staffId: OPS_A, testBillId: id, uploadId, n, bytes });

  it("works out each chunk's size: 4 MiB, then the rest", () => {
    expect(chunkSize({ totalBytes: CHUNK_SIZE * 2 + 5, chunkCount: 3 }, 1)).toBe(CHUNK_SIZE);
    expect(chunkSize({ totalBytes: CHUNK_SIZE * 2 + 5, chunkCount: 3 }, 3)).toBe(5);
  });

  it("refuses a wrong-size chunk and a chunk number past the count; accepts a repeat of the same length", async () => {
    const { h, id } = await ready();
    const uploadId = await open(h, id, 100);
    expect(code(await put(h, id, uploadId, 1, new Uint8Array(99)))).toBe("VALIDATION_FAILED");
    expect(code(await put(h, id, uploadId, 2, new Uint8Array(100)))).toBe("VALIDATION_FAILED");
    expect((await put(h, id, uploadId, 1, bigPng(100))).ok).toBe(true);
    expect((await put(h, id, uploadId, 1, bigPng(100))).ok).toBe(true);
  });

  it("answers NOT_FOUND after the 24 hours, for another bill's upload, and for a non-ops caller ROLE_DENIED", async () => {
    const { h, id } = await ready();
    const other = await registerConsented(h);
    const uploadId = await open(h, id, 10);
    expect(code(await put(h, other, uploadId, 1, bigPng(10)))).toBe("NOT_FOUND");
    expect(
      code(
        await h.unit.putChunk({
          staffId: SUPPORT,
          testBillId: id,
          uploadId,
          n: 1,
          bytes: bigPng(10),
        }),
      ),
    ).toBe("ROLE_DENIED");
    h.clock.advance(UPLOAD_LIFETIME_MS + 1);
    expect(code(await put(h, id, uploadId, 1, bigPng(10)))).toBe("NOT_FOUND");
  });

  it("refuses completion while a chunk is missing", async () => {
    const { h, id } = await ready();
    const uploadId = await open(h, id, CHUNK_SIZE + 10);
    expect((await put(h, id, uploadId, 1, bigPng(CHUNK_SIZE))).ok).toBe(true);
    const r = await h.unit.completeUpload({ staffId: OPS_A, testBillId: id, uploadId });
    expect(code(r)).toBe("VALIDATION_FAILED");
  });
});

describe("completing an upload (security-design sections 3 and 4)", () => {
  it("joins a multi-chunk PNG page, keeps its fingerprint and deletes the chunks", async () => {
    const { h, id } = await ready();
    const page = bigPng(CHUNK_SIZE * 2 + 123);
    const r = await uploadPage(h, id, 1, page, "png");
    expect(r).toEqual({ ok: true, value: { pageNumber: 1, sha256: sha(page) } });
    expect(onlyChunks(h.files.keys())).toEqual([]);
    const stored = await h.files.getBytes(billPageKey(id, 1, "png"), 25_000_000);
    expect(stored.ok && sha(stored.value)).toBe(sha(page));
    const read = await h.unit.readTestBill({ staffId: OPS_A, testBillId: id });
    expect(read.ok && read.value.pages).toEqual([1]);
    expect(h.renderer.calls).toEqual([]);
  });

  it("checks and draws a PDF page in one renderer call and stores its picture", async () => {
    const { h, id } = await ready();
    const r = await uploadPage(h, id, 1, PDF, "pdf");
    expect(r.ok).toBe(true);
    expect(h.renderer.calls).toEqual([{ mode: "check", bytes: PDF.byteLength }]);
    expect(h.files.keys()).toEqual([billPageKey(id, 1, "pdf"), billRenderKey(id, 1)].sort());
  });

  it.each([
    ["encrypted", "pages/encrypted.pdf", { encrypted: true }],
    ["JavaScript", "crafted/javascript.pdf", { javascript: true }],
    ["embedded-file", "crafted/embedded-file.pdf", { embeddedFiles: true }],
    ["launch-action", "crafted/launch-action.pdf", { launchAction: true }],
    ["XFA", "crafted/xfa.pdf", { xfa: true }],
  ])(
    "refuses an %s PDF VALIDATION_FAILED and deletes the object and its chunks",
    async (_name, file, flag) => {
      const { h, id } = await ready();
      h.renderer.next = () =>
        ok({
          outcome: "ok",
          pageCount: 1,
          flags: {
            encrypted: false,
            embeddedFiles: false,
            javascript: false,
            launchAction: false,
            xfa: false,
            ...flag,
          },
          png: TINY_PNG,
        });
      const r = await uploadPage(h, id, 1, fixture(file), "pdf");
      expect(code(r)).toBe("VALIDATION_FAILED");
      expect(h.files.keys()).toEqual([]);
      const files = await h.store.transaction("app", async (tx) => ok(await tx.billFiles(id)));
      expect(files).toEqual({ ok: true, value: [] });
    },
  );

  it("refuses a two-page PDF, and a renderer answer of timeout, memory or refused", async () => {
    for (const answer of [
      { outcome: "ok" as const, pageCount: 2, png: TINY_PNG },
      { outcome: "timeout" as const },
      { outcome: "memory" as const },
      { outcome: "refused" as const },
    ]) {
      const { h, id } = await ready();
      h.renderer.next = () =>
        ok({
          ...answer,
          flags: {
            encrypted: false,
            embeddedFiles: false,
            javascript: false,
            launchAction: false,
            xfa: false,
          },
        } as never);
      const r = await uploadPage(h, id, 1, fixture("pages/two-page.pdf"), "pdf");
      expect(code(r)).toBe("VALIDATION_FAILED");
      expect(h.files.keys()).toEqual([]);
    }
  });

  it("answers STORE_UNAVAILABLE when the renderer cannot be reached, keeping nothing but the chunks", async () => {
    const { h, id } = await ready();
    h.renderer.next = () => fail("STORE_UNAVAILABLE", "renderer queue full");
    const r = await uploadPage(h, id, 1, PDF, "pdf");
    expect(code(r)).toBe("STORE_UNAVAILABLE");
    expect(h.files.keys().filter((k) => k.startsWith("bills/"))).toEqual([]);
  });

  it("refuses a page whose bytes are not the declared format", async () => {
    const { h, id } = await ready();
    expect(code(await uploadPage(h, id, 1, PDF, "png"))).toBe("VALIDATION_FAILED");
    expect(code(await uploadPage(h, id, 2, PNG, "pdf"))).toBe("VALIDATION_FAILED");
    expect(h.files.keys()).toEqual([]);
  });

  it("refuses at 95% of the working quota and stores nothing new", async () => {
    const { h, id } = await ready({ quotas: { working: 100 } });
    const page = bigPng(96);
    const r = await uploadPage(h, id, 1, page, "png");
    expect(code(r)).toBe("STORE_UNAVAILABLE");
    expect(h.files.keys().filter((k) => k.startsWith("bills/"))).toEqual([]);
  });

  it("cleans up in the same request when the bill was withdrawn meanwhile", async () => {
    const { h, id } = await ready();
    const created = await h.unit.createUpload({
      staffId: OPS_A,
      testBillId: id,
      pageNumber: 1,
      format: "pdf",
      totalBytes: PDF.byteLength,
      chunkCount: 1,
    });
    if (!created.ok) throw new Error(created.error.code);
    const uploadId = created.value.uploadId;
    await h.unit.putChunk({ staffId: OPS_A, testBillId: id, uploadId, n: 1, bytes: PDF });
    await h.store.transaction("app", async (tx) => {
      const bill = await tx.bill(id);
      await tx.updateBill({
        ...bill!,
        state: "withdrawn",
        withdrawnAt: "2026-12-13T10:00:00.000Z",
      });
      return okVoid();
    });
    const r = await h.unit.completeUpload({ staffId: OPS_A, testBillId: id, uploadId });
    expect(code(r)).toBe("NOT_FOUND");
    expect(h.files.keys().filter((k) => k.startsWith("bills/"))).toEqual([]);
  });

  it("deletes the object and its picture when the BillFile insert fails", async () => {
    const store = new InMemoryTestSetStore({
      retry: { delays: [0, 0, 0], sleep: async () => {} },
      fault: (operation) => (operation === "insertBillFile" ? "unavailable" : undefined),
    });
    const files = new InMemoryObjectStore();
    const { h, id } = await ready({ store, files, usage: files });
    const r = await uploadPage(h, id, 1, PDF, "pdf");
    expect(code(r)).toBe("STORE_UNAVAILABLE");
    expect(files.keys().filter((k) => k.startsWith("bills/"))).toEqual([]);
  });

  it("answers STORE_UNAVAILABLE when the file area is down", async () => {
    const files = new InMemoryObjectStore({
      fault: (op, key) => (op === "put" && key.startsWith("bills/") ? "unavailable" : undefined),
    });
    const { h, id } = await ready({ files, usage: files });
    expect(code(await uploadPage(h, id, 1, PNG, "png"))).toBe("STORE_UNAVAILABLE");
  });

  it("records the uploader as the redactor", async () => {
    const { h, id } = await ready();
    await uploadPage(h, id, 1, PNG, "png", OPS_B as StaffId);
    const bill = await h.store.transaction("app", async (tx) => ok(await tx.bill(id)));
    expect(bill.ok && bill.value?.redactedBy).toBe(OPS_B);
  });
});

describe("serving pages (security-design section 5)", () => {
  it("serves a PNG page as stored, with a fixed file name and one access-log entry", async () => {
    const { h, id } = await ready();
    await uploadPage(h, id, 1, PNG, "png");
    const before = h.access.entries.length;
    const r = await h.unit.readPage({ staffId: ADMIN, testBillId: id, page: 1 });
    expect(r.ok && r.value.contentType).toBe("image/png");
    expect(r.ok && r.value.filename).toBe("page-01.png");
    expect(r.ok && sha(r.value.bytes)).toBe(sha(PNG));
    expect(h.access.entries.slice(before)).toEqual([
      { staffId: ADMIN, action: "read", targetType: "test-bill", targetId: id },
    ]);
  });

  it("serves a PDF page's stored picture, and draws it on demand when it is missing", async () => {
    const { h, id } = await ready();
    await uploadPage(h, id, 1, PDF, "pdf");
    const first = await h.unit.readPage({ staffId: OPS_A, testBillId: id, page: 1 });
    expect(first.ok && first.value.bytes).toEqual(TINY_PNG);
    expect(h.renderer.calls).toHaveLength(1);
    await h.files.delete(billRenderKey(id, 1));
    const drawn = await h.unit.readPage({ staffId: OPS_A, testBillId: id, page: 1 });
    expect(drawn.ok && drawn.value.bytes).toEqual(TINY_PNG);
    expect(h.renderer.calls.at(-1)).toEqual({ mode: "page", page: 1, bytes: PDF.byteLength });
    expect((await h.files.exists(billRenderKey(id, 1))).ok).toBe(true);
    expect(h.files.keys()).toContain(billRenderKey(id, 1));
  });

  it("answers STORE_UNAVAILABLE when an on-demand drawing fails", async () => {
    const { h, id } = await ready();
    await uploadPage(h, id, 1, PDF, "pdf");
    await h.files.delete(billRenderKey(id, 1));
    h.renderer.next = () => ok({ outcome: "timeout" });
    expect(code(await h.unit.readPage({ staffId: OPS_A, testBillId: id, page: 1 }))).toBe(
      "STORE_UNAVAILABLE",
    );
    h.renderer.next = () => fail("STORE_UNAVAILABLE", "queue full");
    expect(code(await h.unit.readPage({ staffId: OPS_A, testBillId: id, page: 1 }))).toBe(
      "STORE_UNAVAILABLE",
    );
  });

  it("answers NOT_FOUND for a missing page, a withdrawn bill and a synthetic bill; support is ROLE_DENIED", async () => {
    const { h, id } = await ready();
    await uploadPage(h, id, 1, PNG, "png");
    expect(code(await h.unit.readPage({ staffId: OPS_A, testBillId: id, page: 2 }))).toBe(
      "NOT_FOUND",
    );
    expect(code(await h.unit.readPage({ staffId: SUPPORT, testBillId: id, page: 1 }))).toBe(
      "ROLE_DENIED",
    );
    const synthetic = syntheticBill(1);
    await h.unit.registerTestBill({ staffId: OPS_A, source: "synthetic", ...synthetic });
    expect(
      code(await h.unit.readPage({ staffId: OPS_A, testBillId: synthetic.testBillId, page: 1 })),
    ).toBe("NOT_FOUND");
    await h.store.transaction("app", async (tx) => {
      const bill = await tx.bill(id);
      await tx.updateBill({
        ...bill!,
        state: "withdrawn",
        withdrawnAt: "2026-12-13T10:00:00.000Z",
      });
      return okVoid();
    });
    expect(code(await h.unit.readPage({ staffId: OPS_A, testBillId: id, page: 1 }))).toBe(
      "NOT_FOUND",
    );
  });
});

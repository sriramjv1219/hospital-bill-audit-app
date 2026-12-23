// internal-ui code-generation Step 33 (W11 step 3; NFR1.7; performance-design section 5): the
// chunked page upload on a fake clock: chunking, the resends after 2, 4 and 8 s, the 110-call
// rolling-minute margin, the 60 s pause on 429, the type check by first bytes, and the closed-
// uploads answer passed on unchanged. Every file is made-up bytes.
import { CHUNK_SIZE } from "@/contracts/shared/testSet/testSet";
import type { CallOptions } from "@/units/internal-ui/api/ApiClient";
import { CallPacer, PACED_CALLS_PER_MINUTE } from "@/units/internal-ui/api/callPacer";
import {
  chunkCountOf,
  fileSource,
  MAX_RATE_LIMIT_PAUSES,
  RESEND_DELAYS_MS,
  sniffFormat,
  uploadPage,
  type PageSource,
  type UploadProgress,
} from "@/units/internal-ui/uploads/uploadFile";
import { fakeClient, ready, refused } from "../fakeClient";

const BILL = "tbl_FFFFFFFFFFFFFFFFFFFFFF";
const PDF_HEAD = [0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37];
const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** A made-up file of `size` bytes starting with `head`, read without holding it whole. */
function source(size: number, head: number[] = PDF_HEAD): PageSource & { reads: number[][] } {
  const reads: number[][] = [];
  return {
    size,
    reads,
    read: async (start, end) => {
      reads.push([start, end]);
      const out = new Uint8Array(end - start);
      for (let i = start; i < end && i < head.length; i += 1) out[i - start] = head[i]!;
      return out;
    },
  };
}

/** A fake clock: `sleep` moves time on at once and records the waits. */
function clock() {
  let now = 0;
  const waits: number[] = [];
  return {
    now: () => now,
    waits,
    sleep: async (ms: number) => {
      waits.push(ms);
      now += ms;
    },
  };
}

const network = refused({ status: 0, code: "NETWORK", kind: "unavailable" });

function uploadClient(chunk: (o: CallOptions, n: number) => ReturnType<typeof ready>) {
  return fakeClient({
    "POST /test-bills/{testBillId}/uploads": () =>
      ready({ uploadId: "upl_GGGGGGGGGGGGGGGGGGGGGG", expiresAt: "2026-12-24T00:00:00Z" }, 201),
    "PUT /test-bills/{testBillId}/uploads/{uploadId}/chunks/{n}": chunk,
    "POST /test-bills/{testBillId}/uploads/{uploadId}/complete": () =>
      ready({ pageNumber: 2, sha256: "a".repeat(64) }),
  });
}

describe("sniffFormat and chunks", () => {
  it("tells a PDF and a PNG by their first bytes, and nothing else", () => {
    expect(sniffFormat(Uint8Array.from(PDF_HEAD))).toBe("pdf");
    expect(sniffFormat(Uint8Array.from(PNG_HEAD))).toBe("png");
    expect(sniffFormat(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBeUndefined(); // a JPEG
    expect(sniffFormat(Uint8Array.from([0x25, 0x50]))).toBeUndefined();
    expect(sniffFormat(new Uint8Array())).toBeUndefined();
  });

  it("counts 4 MiB chunks: a 25 MB page is 6 chunks", () => {
    expect(chunkCountOf(1)).toBe(1);
    expect(chunkCountOf(CHUNK_SIZE)).toBe(1);
    expect(chunkCountOf(CHUNK_SIZE + 1)).toBe(2);
    expect(chunkCountOf(25_000_000)).toBe(6);
  });

  it("reads a browser file slice by slice", async () => {
    const blob = new Blob([Uint8Array.from([1, 2, 3, 4, 5])]);
    Object.defineProperty(Blob.prototype, "arrayBuffer", {
      configurable: true,
      value(this: Blob) {
        return new Response(this).arrayBuffer();
      },
    });
    const file = fileSource(blob);
    expect(file.size).toBe(5);
    expect([...(await file.read(1, 3))]).toEqual([2, 3]);
  });
});

describe("uploadPage", () => {
  it("opens, sends every chunk in order once, completes, and answers the SHA-256", async () => {
    const c = clock();
    const fake = uploadClient(() => ready(undefined, 204));
    const file = source(CHUNK_SIZE * 2 + 10);
    const progress: UploadProgress[] = [];
    const done = await uploadPage(
      { testBillId: BILL, pageNumber: 2, file },
      { client: fake.client, sleep: c.sleep, onProgress: (p) => progress.push(p) },
    );
    expect(done).toEqual({ ok: true, pageNumber: 2, sha256: "a".repeat(64) });
    expect(fake.callsOf("POST /test-bills/{testBillId}/uploads")[0]!.body).toEqual({
      pageNumber: 2,
      format: "pdf",
      totalBytes: CHUNK_SIZE * 2 + 10,
      chunkCount: 3,
    });
    const chunks = fake.callsOf("PUT /test-bills/{testBillId}/uploads/{uploadId}/chunks/{n}");
    expect(chunks.map((o) => o.params!.n)).toEqual([1, 2, 3]);
    expect(chunks.map((o) => (o.body as Uint8Array).byteLength)).toEqual([
      CHUNK_SIZE,
      CHUNK_SIZE,
      10,
    ]);
    expect(progress.map((p) => p.step)).toEqual([
      "opening",
      "sending",
      "sending",
      "sending",
      "completing",
    ]);
    expect(c.waits).toEqual([]);
  });

  it("resends only the failed chunk after 2 s, 4 s and 8 s, with the same length", async () => {
    const c = clock();
    const fake = uploadClient((_o, n) => (n <= 3 ? network : ready(undefined, 204)));
    const progress: UploadProgress[] = [];
    const done = await uploadPage(
      { testBillId: BILL, pageNumber: 1, file: source(100) },
      { client: fake.client, sleep: c.sleep, onProgress: (p) => progress.push(p) },
    );
    expect(done.ok).toBe(true);
    expect(c.waits).toEqual([...RESEND_DELAYS_MS]);
    const chunks = fake.callsOf("PUT /test-bills/{testBillId}/uploads/{uploadId}/chunks/{n}");
    expect(chunks).toHaveLength(4);
    expect(new Set(chunks.map((o) => (o.body as Uint8Array).byteLength))).toEqual(new Set([100]));
    expect(progress.filter((p) => p.step === "resending")).toHaveLength(3);
  });

  it("stops after three resends and answers the failure", async () => {
    const c = clock();
    const fake = uploadClient(() =>
      refused({ status: 503, code: "STORE_UNAVAILABLE", kind: "unavailable" }),
    );
    const done = await uploadPage(
      { testBillId: BILL, pageNumber: 1, file: source(100) },
      { client: fake.client, sleep: c.sleep },
    );
    expect(done).toMatchObject({ ok: false, error: { code: "STORE_UNAVAILABLE" } });
    expect(fake.callsOf("PUT /test-bills/{testBillId}/uploads/{uploadId}/chunks/{n}")).toHaveLength(
      4,
    );
    expect(fake.callsOf("POST /test-bills/{testBillId}/uploads/{uploadId}/complete")).toHaveLength(
      0,
    );
  });

  it("never resends a refused chunk", async () => {
    const c = clock();
    const fake = uploadClient(() => refused({ code: "VALIDATION_FAILED" }));
    const done = await uploadPage(
      { testBillId: BILL, pageNumber: 1, file: source(100) },
      { client: fake.client, sleep: c.sleep },
    );
    expect(done).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    expect(c.waits).toEqual([]);
  });

  it("pauses 60 s on a 429, then sends the refused chunk again", async () => {
    const c = clock();
    const limited = refused({ status: 429, code: "RATE_LIMITED", kind: "rate-limited" });
    const fake = uploadClient((_o, n) => (n === 1 ? limited : ready(undefined, 204)));
    const progress: UploadProgress[] = [];
    const done = await uploadPage(
      { testBillId: BILL, pageNumber: 1, file: source(100) },
      { client: fake.client, sleep: c.sleep, onProgress: (p) => progress.push(p) },
    );
    expect(done.ok).toBe(true);
    expect(c.waits).toEqual([60_000]);
    expect(progress.some((p) => p.step === "paused")).toBe(true);
  });

  it("gives up after five 429 pauses", async () => {
    const c = clock();
    const limited = refused({ status: 429, code: "PAUSED", kind: "rate-limited" });
    const fake = uploadClient(() => limited);
    const done = await uploadPage(
      { testBillId: BILL, pageNumber: 1, file: source(100) },
      { client: fake.client, sleep: c.sleep },
    );
    expect(done).toMatchObject({ ok: false, error: { kind: "rate-limited" } });
    expect(c.waits).toEqual(Array(MAX_RATE_LIMIT_PAUSES).fill(60_000));
  });

  it("waits before a call that would pass 110 in a rolling minute", async () => {
    const c = clock();
    const pacer = new CallPacer(c.now, c.sleep);
    for (let i = 0; i < PACED_CALLS_PER_MINUTE - 1; i += 1) await pacer.ready();
    expect(pacer.inWindow()).toBe(109);
    const fake = uploadClient(() => ready(undefined, 204));
    const done = await uploadPage(
      { testBillId: BILL, pageNumber: 1, file: source(100) },
      { client: fake.client, sleep: c.sleep, pacer },
    );
    expect(done.ok).toBe(true);
    // The open is call 110; the chunk waits for the window to roll on.
    expect(c.waits).toEqual([60_000]);
  });

  it("refuses a file that is not a PDF or PNG, an empty or too large file, and a bad page", async () => {
    const fake = uploadClient(() => ready(undefined, 204));
    const run = (file: PageSource, pageNumber = 1) =>
      uploadPage(
        { testBillId: BILL, pageNumber, file },
        { client: fake.client, sleep: async () => undefined },
      );
    expect(await run(source(100, [0xff, 0xd8, 0xff]))).toEqual({ ok: false, local: "WRONG_TYPE" });
    expect(await run(source(0))).toEqual({ ok: false, local: "EMPTY" });
    expect(await run(source(25_000_001))).toEqual({ ok: false, local: "TOO_LARGE" });
    expect(await run(source(100), 61)).toEqual({ ok: false, local: "BAD_PAGE_NUMBER" });
    expect(await run(source(100), 0)).toEqual({ ok: false, local: "BAD_PAGE_NUMBER" });
    expect(fake.calls).toHaveLength(0);
  });

  it("sends a PNG as a PNG", async () => {
    const fake = uploadClient(() => ready(undefined, 204));
    await uploadPage(
      { testBillId: BILL, pageNumber: 1, file: source(50, PNG_HEAD) },
      { client: fake.client, sleep: async () => undefined },
    );
    expect(fake.callsOf("POST /test-bills/{testBillId}/uploads")[0]!.body).toMatchObject({
      format: "png",
    });
  });

  it("passes REAL_BILLS_NOT_ALLOWED on unchanged and sends no chunk (D4 item 2)", async () => {
    const fake = fakeClient({
      "POST /test-bills/{testBillId}/uploads": () =>
        refused({ status: 403, code: "REAL_BILLS_NOT_ALLOWED" }),
    });
    const done = await uploadPage(
      { testBillId: BILL, pageNumber: 1, file: source(100) },
      { client: fake.client, sleep: async () => undefined },
    );
    expect(done).toMatchObject({
      ok: false,
      error: { status: 403, code: "REAL_BILLS_NOT_ALLOWED" },
    });
    expect(fake.calls).toHaveLength(1);
  });

  it("answers a fault when the open has no upload ID, and a refused completion", async () => {
    const empty = fakeClient({ "POST /test-bills/{testBillId}/uploads": () => ready({}, 201) });
    expect(
      await uploadPage(
        { testBillId: BILL, pageNumber: 1, file: source(10) },
        { client: empty.client, sleep: async () => undefined },
      ),
    ).toMatchObject({ ok: false, error: { code: "INTERNAL" } });
    const fake = fakeClient({
      "POST /test-bills/{testBillId}/uploads": () =>
        ready({ uploadId: "upl_GGGGGGGGGGGGGGGGGGGGGG" }),
      "PUT /test-bills/{testBillId}/uploads/{uploadId}/chunks/{n}": () => ready(undefined, 204),
      "POST /test-bills/{testBillId}/uploads/{uploadId}/complete": () =>
        refused({ code: "VALIDATION_FAILED" }),
    });
    expect(
      await uploadPage(
        { testBillId: BILL, pageNumber: 1, file: source(10) },
        { client: fake.client, sleep: async () => undefined },
      ),
    ).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
  });
});

describe("CallPacer", () => {
  it("lets 110 calls through in a minute, then waits for the oldest to leave the window", async () => {
    const c = clock();
    const pacer = new CallPacer(c.now, c.sleep);
    for (let i = 0; i < 110; i += 1) await pacer.ready();
    expect(c.waits).toEqual([]);
    await pacer.ready();
    expect(c.waits).toEqual([60_000]);
    expect(pacer.inWindow()).toBe(1);
  });

  it("forgets calls older than a minute", async () => {
    const c = clock();
    const pacer = new CallPacer(c.now, c.sleep, 2, 1_000);
    await pacer.ready();
    await c.sleep(600);
    await pacer.ready();
    await pacer.ready();
    expect(c.waits).toEqual([600, 400]);
  });
});

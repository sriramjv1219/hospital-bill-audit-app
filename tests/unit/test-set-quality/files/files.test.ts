// Step 14: the file store's keys, buckets, quota, no-progress limit and in-memory versioning.
import type { ExportId, TestBillId, UploadId } from "@/contracts/types/ids";
import {
  billPageKey,
  billPrefix,
  billRenderKey,
  bucketOf,
  exportKey,
  HEALTH_PROBE_KEY,
  isTestSetKey,
  quarantineOriginalKey,
  quarantinePrefix,
  quarantineRenderKey,
  quarantineTmpKey,
  uploadChunkKey,
  uploadPrefix,
} from "@/units/test-set-quality/files/keys";
import { checkQuota, QUOTA_REFUSAL_RATIO } from "@/units/test-set-quality/files/quota";
import { InMemoryObjectStore } from "@/units/test-set-quality/files/inMemoryObjectStore";
import { collect, withProgressLimit, NoProgress } from "@/units/test-set-quality/files/objectStore";
import { s3ClientFor, s3LocationOf } from "@/units/test-set-quality/files/s3/s3ObjectStore";
import { createWebObjectStore } from "@/units/test-set-quality/files/s3/webClient";
import { createJobObjectStore } from "@/units/test-set-quality/files/s3/jobClient";
import { createExportObjectStore } from "@/units/test-set-quality/files/s3/exportClient";
import { createRenderObjectStore } from "@/units/test-set-quality/files/s3/renderClient";
import type { Result } from "@/contracts/types/errors";

function valueOf<T>(r: Result<T>): T {
  if (!r.ok) throw new Error(`expected success, got ${r.error.code}`);
  return r.value;
}

const BILL = "tbl_AAAAAAAAAAAAAAAAAAAAAA" as TestBillId;
const UPLOAD = "upl_AAAAAAAAAAAAAAAAAAAAAA" as UploadId;
const EXPORT = "exp_AAAAAAAAAAAAAAAAAAAAAA" as ExportId;
const bytes = (text: string) => new TextEncoder().encode(text);

describe("keys (security-design section 1)", () => {
  it("builds every key of every prefix", () => {
    expect(billPageKey(BILL, 3, "pdf")).toBe(`bills/${BILL}/page-03.pdf`);
    expect(billRenderKey(BILL, 3)).toBe(`bills/${BILL}/render/page-03.png`);
    expect(quarantineOriginalKey(BILL, "jpeg")).toBe(`quarantine/${BILL}/original.jpg`);
    expect(quarantineRenderKey(BILL, 7)).toBe(`quarantine/${BILL}/render/page-007.png`);
    expect(quarantineTmpKey("A".repeat(22))).toBe(`quarantine/tmp/${"A".repeat(22)}`);
    expect(uploadChunkKey(UPLOAD, 6)).toBe(`uploads/${UPLOAD}/6`);
    expect(uploadPrefix(UPLOAD)).toBe(`uploads/${UPLOAD}/`);
    expect(exportKey(EXPORT, 2)).toBe(`exports/${EXPORT}/2.tar`);
    expect(billPrefix(BILL)).toBe(`bills/${BILL}/`);
    expect(quarantinePrefix(BILL)).toBe(`quarantine/${BILL}/`);
    expect(HEALTH_PROBE_KEY).toBe("health/probe");
  });

  it("recognises exactly the keys it builds", () => {
    for (const key of [
      billPageKey(BILL, 1, "png"),
      billRenderKey(BILL, 60),
      quarantineOriginalKey(BILL, "pdf"),
      quarantineRenderKey(BILL, 1),
      uploadChunkKey(UPLOAD, 1),
      exportKey(EXPORT, 0),
      HEALTH_PROBE_KEY,
    ]) {
      expect(isTestSetKey(key)).toBe(true);
    }
    expect(isTestSetKey(`bills/${BILL}/../secret`)).toBe(false);
    expect(isTestSetKey("bills/patient-name.pdf")).toBe(false);
  });

  it("refuses page numbers out of range, a bad temporary name and a negative generation", () => {
    expect(() => billPageKey(BILL, 0, "png")).toThrow(RangeError);
    expect(() => billPageKey(BILL, 61, "png")).toThrow(RangeError);
    expect(() => uploadChunkKey(UPLOAD, 7)).toThrow(RangeError);
    expect(() => quarantineTmpKey("../x")).toThrow(RangeError);
    expect(() => exportKey(EXPORT, -1)).toThrow(RangeError);
  });

  it("puts bills/ in the pages bucket and everything else in the working bucket", () => {
    expect(bucketOf(billPageKey(BILL, 1, "png"))).toBe("pages");
    expect(bucketOf(billRenderKey(BILL, 1))).toBe("pages");
    for (const key of [
      quarantineOriginalKey(BILL, "pdf"),
      uploadChunkKey(UPLOAD, 1),
      exportKey(EXPORT, 1),
      HEALTH_PROBE_KEY,
    ]) {
      expect(bucketOf(key)).toBe("working");
    }
  });
});

describe("quota (infrastructure 'File-area sizing')", () => {
  const usage = (used: number) => ({ usedBytes: async () => ({ ok: true as const, value: used }) });

  it("refuses at 95% of the quota and passes at 94.9%", async () => {
    expect(QUOTA_REFUSAL_RATIO).toBe(0.95);
    const refused = await checkQuota(usage(950), "working", 1000);
    expect(refused).toEqual({
      ok: false,
      error: { code: "STORE_UNAVAILABLE", reason: "file area at 95% of its quota" },
    });
    expect((await checkQuota(usage(949), "working", 1000)).ok).toBe(true);
  });

  it("refuses when usage cannot be read, and passes with no quota set", async () => {
    const broken = {
      usedBytes: async () => ({
        ok: false as const,
        error: { code: "STORE_UNAVAILABLE" as const, reason: "x" },
      }),
    };
    expect((await checkQuota(broken, "working", 1000)).ok).toBe(false);
    expect((await checkQuota(usage(10 ** 12), "working", undefined)).ok).toBe(true);
    expect((await checkQuota(undefined, "working", 1000)).ok).toBe(true);
  });
});

describe("the no-progress limit (NFR14.6)", () => {
  it("ends a stream that stalls", async () => {
    async function* stalled() {
      yield bytes("a");
      await new Promise(() => undefined);
    }
    await expect(collect(withProgressLimit(stalled(), 20), 100)).rejects.toBeInstanceOf(NoProgress);
  });

  it("passes a stream that keeps moving", async () => {
    async function* moving() {
      for (let i = 0; i < 3; i += 1) {
        await new Promise((r) => setTimeout(r, 5));
        yield bytes("ab");
      }
    }
    expect(await collect(withProgressLimit(moving(), 50), 100)).toEqual(bytes("ababab"));
  });

  it("answers STORE_UNAVAILABLE when a streamed put stalls", async () => {
    const files = new InMemoryObjectStore({ noProgressMs: 20 });
    async function* stalled() {
      yield bytes("a");
      await new Promise(() => undefined);
    }
    const put = await files.put(billPageKey(BILL, 1, "png"), { stream: stalled(), sizeBytes: 2 });
    expect(put.ok).toBe(false);
    if (!put.ok) expect(put.error.code).toBe("STORE_UNAVAILABLE");
    expect(files.keys()).toEqual([]);
  });
});

describe("in-memory file area", () => {
  it("hashes a put, reads it whole or by range, and counts usage by bucket", async () => {
    const files = new InMemoryObjectStore();
    const put = await files.put(billPageKey(BILL, 1, "png"), bytes("hello"));
    expect(put).toEqual({
      ok: true,
      value: {
        sha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
        sizeBytes: 5,
      },
    });
    const range = await files.get(billPageKey(BILL, 1, "png"), { start: 1, end: 3 });
    if (!range.ok) throw new Error("get");
    expect(await collect(range.value, 10)).toEqual(bytes("ell"));
    await files.put(uploadChunkKey(UPLOAD, 1), bytes("abc"));
    expect(await files.usedBytes("pages")).toEqual({ ok: true, value: 5 });
    expect(await files.usedBytes("working")).toEqual({ ok: true, value: 3 });
  });

  it("refuses a stream whose length does not match its declared size", async () => {
    const files = new InMemoryObjectStore();
    async function* one() {
      yield bytes("abc");
    }
    const put = await files.put(uploadChunkKey(UPLOAD, 1), { stream: one(), sizeBytes: 4 });
    expect(put.ok).toBe(false);
  });

  it("keeps old versions in the pages bucket only, readable through the restore view only", async () => {
    const files = new InMemoryObjectStore();
    const page = billPageKey(BILL, 1, "png");
    await files.put(page, bytes("v1"));
    await files.put(page, bytes("v2"));
    await files.delete(page);
    expect(valueOf(await files.exists(page))).toBe(false);
    expect(files.restoreView().oldVersions(page)).toEqual([bytes("v1"), bytes("v2")]);
    const chunk = uploadChunkKey(UPLOAD, 1);
    await files.put(chunk, bytes("c"));
    await files.delete(chunk);
    expect(files.restoreView().oldVersions(chunk)).toEqual([]);
  });

  it("counts a missing delete as done, lists by prefix, and reports NOT_FOUND and size limits", async () => {
    const files = new InMemoryObjectStore();
    expect((await files.delete(billPageKey(BILL, 1, "png"))).ok).toBe(true);
    await files.put(billPageKey(BILL, 1, "png"), bytes("a"));
    await files.put(billRenderKey(BILL, 1), bytes("b"));
    expect(valueOf(await files.list(billPrefix(BILL)))).toEqual([
      billPageKey(BILL, 1, "png"),
      billRenderKey(BILL, 1),
    ]);
    expect((await files.get(billPageKey(BILL, 2, "png"))).ok).toBe(false);
    expect((await files.getBytes(billPageKey(BILL, 1, "png"), 0)).ok).toBe(false);
    expect(valueOf(await files.getBytes(billPageKey(BILL, 1, "png"), 1))).toEqual(bytes("a"));
  });

  it("answers STORE_UNAVAILABLE for every operation when the file area is down", async () => {
    const files = new InMemoryObjectStore({ fault: () => "unavailable" });
    const key = billPageKey(BILL, 1, "png");
    for (const answer of await Promise.all([
      files.put(key, bytes("a")),
      files.get(key),
      files.getBytes(key, 1),
      files.exists(key),
      files.delete(key),
      files.list("bills/"),
      files.usedBytes("pages"),
    ])) {
      expect(answer.ok).toBe(false);
    }
  });
});

describe("S3 clients per credential (NFR7.1, NFR7.3)", () => {
  const s3 = {
    endpoint: "https://s3.example",
    region: "ap-south-1",
    pagesBucket: "p",
    workingBucket: "w",
  };
  const cred = { accessKeyId: "id", secretAccessKey: "secret" };

  it("refuses a plain-HTTP endpoint unless a test allows it, and a URL that is not one", () => {
    expect(s3ClientFor({ ...s3, endpoint: "http://127.0.0.1:9000" }, cred).ok).toBe(false);
    expect(
      s3ClientFor({ ...s3, endpoint: "http://127.0.0.1:9000" }, cred, { allowPlainEndpoint: true })
        .ok,
    ).toBe(true);
    expect(s3ClientFor({ ...s3, endpoint: "not a url" }, cred).ok).toBe(false);
    expect(s3LocationOf({}).ok).toBe(false);
  });

  it("builds each credential's store only from its own credential", () => {
    const none = { s3, fileCredentials: {} };
    expect(createWebObjectStore(none).ok).toBe(false);
    expect(createJobObjectStore(none).ok).toBe(false);
    expect(createExportObjectStore(none).ok).toBe(false);
    expect(createRenderObjectStore(none).ok).toBe(false);
    expect(createWebObjectStore({ s3, fileCredentials: { app: cred } }).ok).toBe(true);
    expect(createJobObjectStore({ s3, fileCredentials: { job: cred } }).ok).toBe(true);
    expect(createExportObjectStore({ s3, fileCredentials: { export: cred } }).ok).toBe(true);
    expect(createRenderObjectStore({ s3, fileCredentials: { render: cred } }).ok).toBe(true);
    expect(createWebObjectStore({ s3, fileCredentials: { job: cred } }).ok).toBe(false);
  });
});

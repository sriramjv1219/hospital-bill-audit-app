import "server-only";
import type { ExportId, TestBillId, UploadId } from "@/contracts/types/ids";

/*
 * Every file-area key of the test set (security-design section 1; infrastructure-specification
 * "two buckets"; code-generation Step 12). Keys carry IDs and numbers only, never a name or a file
 * name, so every right can be scoped by prefix. `bills/` lives in the versioned pages bucket;
 * everything else lives in the unversioned working bucket.
 */

/** The two buckets: pages (versioned, the recovery point) and working (never versioned). */
export const BUCKETS = ["pages", "working"] as const;
/** A bucket. */
export type Bucket = (typeof BUCKETS)[number];

const two = (n: number) => String(n).padStart(2, "0");
const three = (n: number) => String(n).padStart(3, "0");

function page(n: number, max: number): number {
  if (!Number.isInteger(n) || n < 1 || n > max) throw new RangeError("page number out of range");
  return n;
}

/** A redacted page: `bills/<id>/page-NN.<pdf|png>`. */
export function billPageKey(id: TestBillId, n: number, format: "pdf" | "png"): string {
  return `bills/${id}/page-${two(page(n, 60))}.${format}`;
}

/** A redacted page's picture: `bills/<id>/render/page-NN.png`. */
export function billRenderKey(id: TestBillId, n: number): string {
  return `bills/${id}/render/page-${two(page(n, 60))}.png`;
}

/** A beta original in quarantine: `quarantine/<id>/original.<pdf|png|jpg>`. */
export function quarantineOriginalKey(id: TestBillId, format: "pdf" | "png" | "jpeg"): string {
  return `quarantine/${id}/original.${format === "jpeg" ? "jpg" : format}`;
}

/** A page picture of a beta original: `quarantine/<id>/render/page-NNN.png`. */
export function quarantineRenderKey(id: TestBillId, n: number): string {
  return `quarantine/${id}/render/page-${three(page(n, 60))}.png`;
}

/** The beta sink's temporary object: `quarantine/tmp/<uuid>`. */
export function quarantineTmpKey(uuid: string): string {
  if (!/^[A-Za-z0-9_-]{22}$/.test(uuid)) throw new RangeError("temporary name");
  return `quarantine/tmp/${uuid}`;
}

/** One upload chunk: `uploads/<uploadId>/<n>`. */
export function uploadChunkKey(id: UploadId, n: number): string {
  return `uploads/${id}/${page(n, 6)}`;
}

/** All chunks of one upload. */
export function uploadPrefix(id: UploadId): string {
  return `uploads/${id}/`;
}

/** One build attempt of an export archive: `exports/<exportId>/<generation>.tar`. */
export function exportKey(id: ExportId, generation: number): string {
  if (!Number.isInteger(generation) || generation < 0) throw new RangeError("generation");
  return `exports/${id}/${generation}.tar`;
}

/** The one fixed object the health route reads. */
export const HEALTH_PROBE_KEY = "health/probe";

/** Everything stored under one bill in the pages bucket, pictures included. */
export function billPrefix(id: TestBillId): string {
  return `bills/${id}/`;
}

/** Everything stored under one bill in quarantine, pictures included. */
export function quarantinePrefix(id: TestBillId): string {
  return `quarantine/${id}/`;
}

const KEY_PATTERNS: readonly RegExp[] = [
  /^bills\/tbl_[A-Za-z0-9_-]{22}\/page-\d{2}\.(pdf|png)$/,
  /^bills\/tbl_[A-Za-z0-9_-]{22}\/render\/page-\d{2}\.png$/,
  /^quarantine\/tbl_[A-Za-z0-9_-]{22}\/original\.(pdf|png|jpg)$/,
  /^quarantine\/tbl_[A-Za-z0-9_-]{22}\/render\/page-\d{3}\.png$/,
  /^quarantine\/tmp\/[A-Za-z0-9_-]{22}$/,
  /^uploads\/upl_[A-Za-z0-9_-]{22}\/[1-6]$/,
  /^exports\/exp_[A-Za-z0-9_-]{22}\/\d+\.tar$/,
  /^health\/probe$/,
];

/** True when `key` is one of the fixed key forms. */
export function isTestSetKey(key: string): boolean {
  return KEY_PATTERNS.some((p) => p.test(key));
}

/** The bucket a key lives in: `bills/` in the pages bucket, every other prefix in the working one. */
export function bucketOf(key: string): Bucket {
  return key.startsWith("bills/") ? "pages" : "working";
}

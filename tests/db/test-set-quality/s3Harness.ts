// The S3-compatible server's test harness (code-generation Step 14): reads `.test-set-s3.json`
// written by `npm run test:s3:up` and gives one client per credential. Synthetic bytes only. When
// the server is not up the suites skip with a reason locally and FAIL in CI.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { DeleteObjectCommand, ListObjectVersionsCommand, S3Client } from "@aws-sdk/client-s3";
import {
  S3ObjectStore,
  s3ClientFor,
  type S3Location,
} from "@/units/test-set-quality/files/s3/s3ObjectStore";

const FILE = path.join(process.cwd(), ".test-set-s3.json");

/** A credential of the emulator. */
export type S3CredentialName = "web" | "job" | "export" | "render" | "restore";

interface S3File {
  readonly endpoint: string;
  readonly region: string;
  readonly pagesBucket: string;
  readonly workingBucket: string;
  readonly root: { accessKeyId: string; secretAccessKey: string };
  readonly credentials: Record<S3CredentialName, { accessKeyId: string; secretAccessKey: string }>;
}

/** The connection file, when the server is up. */
export function s3File(): S3File | undefined {
  if (!existsSync(FILE)) return undefined;
  return JSON.parse(readFileSync(FILE, "utf8")) as S3File;
}

const CI = process.env.CI === "true" || process.env.CI === "1";

/** `describe` that runs only with the emulator: skipped locally without it, failing in CI. */
export function describeS3(name: string, body: () => void): void {
  if (s3File()) {
    describe(name, body);
  } else if (CI) {
    describe(name, () => {
      it("needs the throwaway S3-compatible server (run `npm run test:s3:up`)", () => {
        throw new Error("the file tests need the throwaway S3-compatible server");
      });
    });
  } else {
    describe.skip(`${name} (skipped: no throwaway S3 server; run npm run test:s3:up)`, body);
  }
}

/** The bucket location of the emulator. */
export function location(): S3Location {
  const f = s3File()!;
  return {
    endpoint: f.endpoint,
    region: f.region,
    pagesBucket: f.pagesBucket,
    workingBucket: f.workingBucket,
  };
}

/** A raw S3 client signed with one credential, or the root credential. */
export function rawClient(name: S3CredentialName | "root"): S3Client {
  const f = s3File()!;
  const credentials = name === "root" ? f.root : f.credentials[name];
  return new S3Client({
    endpoint: f.endpoint,
    region: f.region,
    forcePathStyle: true,
    credentials,
    maxAttempts: 1,
  });
}

/** The unit's object store as one credential sees it. */
export function storeAs(name: Exclude<S3CredentialName, "restore">): S3ObjectStore {
  const f = s3File()!;
  const client = s3ClientFor(location(), f.credentials[name], { allowPlainEndpoint: true });
  if (!client.ok) throw new Error(client.error.reason);
  return new S3ObjectStore(client.value, location());
}

/** "allowed" or "refused" (403), or the error name for anything else. */
export async function outcome(call: Promise<unknown>): Promise<string> {
  try {
    await call;
    return "allowed";
  } catch (error) {
    const e = error as { name?: string; $metadata?: { httpStatusCode?: number } };
    if (e.$metadata?.httpStatusCode === 403 || e.name === "AccessDenied") return "refused";
    return e.name ?? "error";
  }
}

/** Removes every version and delete marker under a prefix in both buckets (root). */
export async function purge(prefix: string): Promise<void> {
  const root = rawClient("root");
  for (const bucket of [location().pagesBucket, location().workingBucket]) {
    const all = await root.send(new ListObjectVersionsCommand({ Bucket: bucket, Prefix: prefix }));
    for (const v of [...(all.Versions ?? []), ...(all.DeleteMarkers ?? [])]) {
      await root.send(
        new DeleteObjectCommand({ Bucket: bucket, Key: v.Key, VersionId: v.VersionId }),
      );
    }
  }
}

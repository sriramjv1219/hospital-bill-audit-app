// The intake bucket's test harness (code-generation Step 12): reads `.document-intake-s3.json`,
// written by `npm run test:s3:intake` on the throwaway server `npm run test:s3:up` starts, and gives
// one store per credential. Synthetic bytes only. Without the file the suites skip with a reason
// locally and FAIL in CI.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { S3Client } from "@aws-sdk/client-s3";
import type { IntakeFileCredential } from "@/units/document-intake/config";
import { createWebByteStore } from "@/units/document-intake/files/s3/webClient";
import { createWorkerByteStore } from "@/units/document-intake/files/s3/workerClient";
import type { S3ByteStore } from "@/units/document-intake/files/s3/s3ByteStore";

const FILE = path.join(process.cwd(), ".document-intake-s3.json");

/** The connection file. */
export interface IntakeS3File {
  readonly endpoint: string;
  readonly region: string;
  readonly bucket: string;
  readonly root: IntakeFileCredential;
  readonly credentials: Record<"web" | "worker", IntakeFileCredential>;
}

/** The connection file, when the bucket is set up. */
export function intakeS3File(): IntakeS3File | undefined {
  if (!existsSync(FILE)) return undefined;
  return JSON.parse(readFileSync(FILE, "utf8")) as IntakeS3File;
}

const CI = process.env.CI === "true" || process.env.CI === "1";

/** `describe` that runs only with the intake bucket: skipped locally without it, failing in CI. */
export function describeIntakeS3(name: string, body: () => void): void {
  if (intakeS3File()) {
    describe(name, body);
  } else if (CI) {
    describe(name, () => {
      it("needs the intake bucket (run `npm run test:s3:up` then `npm run test:s3:intake`)", () => {
        throw new Error("the intake file tests need the throwaway S3-compatible server");
      });
    });
  } else {
    describe.skip(
      `${name} (skipped: no intake bucket; run npm run test:s3:up then npm run test:s3:intake)`,
      body,
    );
  }
}

/** The byte store of one credential. */
export function intakeStoreAs(kind: "web" | "worker"): S3ByteStore {
  const f = intakeS3File()!;
  const config = {
    process: kind,
    s3: { endpoint: f.endpoint, region: f.region, bucket: f.bucket },
    fileCredential: f.credentials[kind],
  } as const;
  const made =
    kind === "web"
      ? createWebByteStore(config, { allowPlainEndpoint: true })
      : createWorkerByteStore(config, { allowPlainEndpoint: true });
  if (!made.ok) throw new Error(made.error.reason);
  return made.value;
}

/** A raw S3 client of one credential, for the policy matrix. */
export function rawClient(kind: "web" | "worker" | "root"): S3Client {
  const f = intakeS3File()!;
  return new S3Client({
    endpoint: f.endpoint,
    region: f.region,
    forcePathStyle: true,
    credentials: kind === "root" ? f.root : f.credentials[kind],
    maxAttempts: 1,
  });
}

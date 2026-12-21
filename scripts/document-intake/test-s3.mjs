#!/usr/bin/env node
// Sets up document-intake's intake bucket on the throwaway S3-compatible server that
// `npm run test:s3:up` starts (document-intake code-generation Step 11; infra R-08).
//   node scripts/document-intake/test-s3.mjs        sets it up, self-checks, writes .document-intake-s3.json
//   node scripts/document-intake/test-s3.mjs down   removes the bucket's objects and the file
// It reads the server's root credentials from the git-ignored .test-set-s3.json, creates the
// unversioned intake bucket, applies infra/document-intake/s3-policies/ (lifecycle and the web and
// worker policies), creates the web and worker credentials (made now, stored only in the
// git-ignored, owner-only connection file), then runs the self-check. It exits non-zero, and
// writes no connection file, when: the web credential can list; the worker can put; the lifecycle
// does not read back; or deleting an absent key errors.
// Throwaway test credentials, not IDs, so the ID-only restriction on secure random does not apply.
// eslint-disable-next-line no-restricted-imports
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
  ListObjectsV2Command,
  PutBucketLifecycleConfigurationCommand,
} from "@aws-sdk/client-s3";
import {
  admin,
  client,
  INTAKE_BUCKET,
  lifecycle,
  policyFor,
  selfCheck,
  succeeds,
} from "./s3-self-check.mjs";

const ROOT = process.cwd();
const SERVER_FILE = path.join(ROOT, ".test-set-s3.json");
const FILE = path.join(ROOT, ".document-intake-s3.json");
/** The two runtime credentials. */
export const CREDENTIALS = ["web", "worker"];

function fail(message) {
  console.error(`test-s3-intake: ${message}`);
  process.exit(1);
}

const secret = (bytes) => randomBytes(bytes).toString("base64url").replace(/[-_]/g, "x");

async function up() {
  if (!existsSync(SERVER_FILE)) fail("the S3 server is not up; run npm run test:s3:up first");
  const server = JSON.parse(readFileSync(SERVER_FILE, "utf8"));
  const root = server.root;
  const rootClient = client(server, root);
  try {
    const exists = await succeeds(
      rootClient.send(new HeadBucketCommand({ Bucket: INTAKE_BUCKET })),
    );
    if (!exists) await rootClient.send(new CreateBucketCommand({ Bucket: INTAKE_BUCKET }));
    await rootClient.send(
      new PutBucketLifecycleConfigurationCommand({
        Bucket: INTAKE_BUCKET,
        LifecycleConfiguration: lifecycle(),
      }),
    );
    const creds = {};
    for (const name of CREDENTIALS) {
      const credential = { accessKeyId: `di${name}${secret(6)}`, secretAccessKey: secret(24) };
      const policyName = `hbc-di-${name}`;
      await admin(
        server.endpoint,
        server.region,
        root,
        "PUT",
        "/rustfs/admin/v3/add-canned-policy",
        { name: policyName },
        policyFor(name),
      );
      await admin(
        server.endpoint,
        server.region,
        root,
        "PUT",
        "/rustfs/admin/v3/add-user",
        { accessKey: credential.accessKeyId },
        JSON.stringify({ secretKey: credential.secretAccessKey, status: "enabled" }),
      );
      await admin(
        server.endpoint,
        server.region,
        root,
        "PUT",
        "/rustfs/admin/v3/set-user-or-group-policy",
        {
          policyName,
          userOrGroup: credential.accessKeyId,
          isGroup: "false",
        },
      );
      creds[name] = credential;
    }
    const results = await selfCheck(server, root, creds);
    for (const r of results)
      console.log(`test-s3-intake: self-check ${r.passed ? "passed" : "FAILED"}: ${r.name}`);
    if (results.some((r) => !r.passed)) {
      if (existsSync(FILE)) rmSync(FILE);
      fail("the server does not enforce the intake policies the tests rely on");
    }
    writeFileSync(
      FILE,
      JSON.stringify({
        endpoint: server.endpoint,
        region: server.region,
        bucket: INTAKE_BUCKET,
        root,
        credentials: creds,
      }),
      { mode: 0o600 },
    );
    console.log(
      "test-s3-intake: intake bucket ready (connection written to .document-intake-s3.json)",
    );
  } catch (error) {
    fail(`set-up failed: ${error instanceof Error ? error.message : "unknown"}`);
  }
}

async function down() {
  if (existsSync(SERVER_FILE)) {
    const server = JSON.parse(readFileSync(SERVER_FILE, "utf8"));
    const rootClient = client(server, server.root);
    try {
      const listed = await rootClient.send(new ListObjectsV2Command({ Bucket: INTAKE_BUCKET }));
      for (const item of listed.Contents ?? []) {
        await rootClient.send(new DeleteObjectCommand({ Bucket: INTAKE_BUCKET, Key: item.Key }));
      }
    } catch {
      // The server or bucket is gone already.
    }
  }
  if (existsSync(FILE)) rmSync(FILE);
  console.log("test-s3-intake: removed");
}

const command =
  process.argv[1] && path.basename(process.argv[1]) === "test-s3.mjs"
    ? (process.argv[2] ?? "up")
    : undefined;
if (command === "up") await up();
else if (command === "down") await down();
else if (command !== undefined) fail("usage: test-s3.mjs [up|down]");

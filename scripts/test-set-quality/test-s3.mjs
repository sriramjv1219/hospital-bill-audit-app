#!/usr/bin/env node
// Starts and stops the throwaway S3-compatible server the test-set database and file tests use
// (test-set-quality code-generation Step 13; Q2 A; cicd-pipeline section 2).
//   node scripts/test-set-quality/test-s3.mjs up     starts it, sets it up, self-checks, writes .test-set-s3.json
//   node scripts/test-set-quality/test-s3.mjs down   removes it and the file
// The server is RustFS (Apache-2.0, free), pinned by digest. It runs with root credentials made now
// and never stored anywhere but the git-ignored connection file, on a host port Docker picks at
// random on the loopback address. `up` creates the versioned pages bucket and the unversioned
// working bucket, applies the lifecycle rules and the per-credential policies of
// infra/test-set/s3-policies/, creates the web, job, export, render and restore-only credentials
// and the health probe object, then runs the self-check: it exits non-zero, and removes the
// container, unless the server enforces what the tests rely on.
import { spawnSync } from "node:child_process";
// Throwaway test credentials, not IDs, so the ID-only restriction on secure random does not apply.
// eslint-disable-next-line no-restricted-imports
import { createHash, createHmac, randomBytes } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  CreateBucketCommand,
  DeleteObjectCommand,
  GetBucketLifecycleConfigurationCommand,
  GetBucketVersioningCommand,
  GetObjectCommand,
  ListBucketsCommand,
  ListObjectVersionsCommand,
  PutBucketLifecycleConfigurationCommand,
  PutBucketVersioningCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

/** RustFS 1.0.7, pinned by its index digest (looked up 2026-12-13 with `docker image inspect`). */
export const RUSTFS_IMAGE =
  "rustfs/rustfs:1.0.7@sha256:69bd3c4d8d79b74723bfd68c9fbd9085155d4d4b44a5a136d87502f3075cc68c";
const NAME = "hbc-test-set-s3";
const ROOT = process.cwd();
const FILE = path.join(ROOT, ".test-set-s3.json");
const POLICIES = path.join(ROOT, "infra", "test-set", "s3-policies");
const REGION = "us-east-1";
const PAGES_BUCKET = "hbc-ts-pages";
const WORKING_BUCKET = "hbc-ts-working";
/** The five credentials: four runtime ones and the restore-only one. */
export const CREDENTIALS = ["web", "job", "export", "render", "restore"];

function docker(args, options = {}) {
  return spawnSync("docker", args, { encoding: "utf8", ...options });
}

function fail(message) {
  console.error(`test-s3: ${message}`);
  process.exit(1);
}

const secret = (bytes) => randomBytes(bytes).toString("base64url").replace(/[-_]/g, "x");

/** The policy JSON of one credential, with the bucket names filled in. */
export function policyFor(name, buckets = { pages: PAGES_BUCKET, working: WORKING_BUCKET }) {
  return readFileSync(path.join(POLICIES, `${name}.json`), "utf8")
    .replaceAll("${PAGES_BUCKET}", buckets.pages)
    .replaceAll("${WORKING_BUCKET}", buckets.working);
}

/** A lifecycle configuration as stored in the repository. */
export function lifecycle(bucket) {
  return JSON.parse(readFileSync(path.join(POLICIES, `lifecycle-${bucket}.json`), "utf8"));
}

/** The lifecycle rules as compared: one line per rule, whatever shape the server answers in. */
export function lifecycleLines(rules) {
  return (rules ?? [])
    .map((r) =>
      [
        r.ID,
        r.Status,
        r.Filter?.Prefix ?? r.Prefix ?? "",
        r.Expiration?.Days ?? "-",
        r.NoncurrentVersionExpiration?.NoncurrentDays ?? "-",
        r.AbortIncompleteMultipartUpload?.DaysAfterInitiation ?? "-",
      ].join("|"),
    )
    .sort();
}

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const hmac = (key, data) => createHmac("sha256", key).update(data).digest();

/** A signed call of the server's admin API (AWS Signature Version 4, service s3). */
async function admin(endpoint, root, method, apiPath, query, body = "") {
  const url = new URL(endpoint);
  const amzDate = new Date().toISOString().replace(/[-:]|\.\d{3}/g, "");
  const day = amzDate.slice(0, 8);
  const payloadHash = sha256(body);
  const encode = (v) =>
    encodeURIComponent(v).replace(
      /[!'()*]/g,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
    );
  const canonicalQuery = Object.keys(query)
    .sort()
    .map((k) => `${encode(k)}=${encode(query[k])}`)
    .join("&");
  const headers = { host: url.host, "x-amz-content-sha256": payloadHash, "x-amz-date": amzDate };
  const signed = Object.keys(headers).sort();
  const canonical = [
    method,
    apiPath,
    canonicalQuery,
    ...signed.map((h) => `${h}:${headers[h]}`),
    "",
    signed.join(";"),
    payloadHash,
  ].join("\n");
  const scope = `${day}/${REGION}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n");
  let key = hmac(`AWS4${root.secretAccessKey}`, day);
  for (const part of [REGION, "s3", "aws4_request"]) key = hmac(key, part);
  const signature = createHmac("sha256", key).update(toSign).digest("hex");
  const response = await fetch(
    `${endpoint}${apiPath}${canonicalQuery ? `?${canonicalQuery}` : ""}`,
    {
      method,
      headers: {
        ...headers,
        authorization: `AWS4-HMAC-SHA256 Credential=${root.accessKeyId}/${scope}, SignedHeaders=${signed.join(";")}, Signature=${signature}`,
      },
      body: body === "" ? undefined : body,
    },
  );
  if (!response.ok) throw new Error(`admin ${apiPath} answered ${response.status}`);
}

function client(endpoint, credentials) {
  return new S3Client({
    endpoint,
    region: REGION,
    forcePathStyle: true,
    credentials,
    maxAttempts: 1,
  });
}

async function refused(promise) {
  try {
    await promise;
    return false;
  } catch (error) {
    const status = error?.$metadata?.httpStatusCode;
    return status === 403 || error?.name === "AccessDenied";
  }
}

/** The self-check of cicd section 2: each line is a check and whether the server passed it. */
async function selfCheck(endpoint, root, creds) {
  const rootClient = client(endpoint, root);
  const as = (name) => client(endpoint, creds[name]);
  const key = "bills/tbl_selfcheckselfcheck000000/page-01.png";
  await rootClient.send(new PutObjectCommand({ Bucket: PAGES_BUCKET, Key: key, Body: "first" }));
  await rootClient.send(new PutObjectCommand({ Bucket: PAGES_BUCKET, Key: key, Body: "second" }));
  const versions = await rootClient.send(
    new ListObjectVersionsCommand({ Bucket: PAGES_BUCKET, Prefix: key }),
  );
  const old = (versions.Versions ?? []).find((v) => !v.IsLatest)?.VersionId;
  const results = [];
  const check = (name, passed) => results.push({ name, passed: Boolean(passed) });
  const versioning = await rootClient.send(
    new GetBucketVersioningCommand({ Bucket: PAGES_BUCKET }),
  );
  const workingVersioning = await rootClient.send(
    new GetBucketVersioningCommand({ Bucket: WORKING_BUCKET }),
  );
  check("pages bucket is versioned", versioning.Status === "Enabled");
  check("working bucket is not versioned", workingVersioning.Status === undefined);
  check("an old version exists", old !== undefined);
  let currentRead = false;
  try {
    const got = await as("web").send(new GetObjectCommand({ Bucket: PAGES_BUCKET, Key: key }));
    currentRead = (await got.Body.transformToString()) === "second";
  } catch {
    currentRead = false;
  }
  check("the web credential's read of the current version succeeds", currentRead);
  if (old) {
    check(
      "a runtime credential's read of an old version is refused",
      await refused(
        as("web").send(new GetObjectCommand({ Bucket: PAGES_BUCKET, Key: key, VersionId: old })),
      ),
    );
    let restoreRead = false;
    try {
      const got = await as("restore").send(
        new GetObjectCommand({ Bucket: PAGES_BUCKET, Key: key, VersionId: old }),
      );
      restoreRead = (await got.Body.transformToString()) === "first";
    } catch {
      restoreRead = false;
    }
    check("the restore-only credential's read of an old version succeeds", restoreRead);
    check(
      "a runtime credential's listing of old versions is refused",
      await refused(
        as("job").send(new ListObjectVersionsCommand({ Bucket: PAGES_BUCKET, Prefix: "bills/" })),
      ),
    );
  }
  check(
    "the web credential's write under exports/ is refused",
    await refused(
      as("web").send(
        new PutObjectCommand({ Bucket: WORKING_BUCKET, Key: "exports/selfcheck.tar", Body: "x" }),
      ),
    ),
  );
  check(
    "the render credential's write outside */render/ is refused (key-pattern denial)",
    await refused(
      as("render").send(new PutObjectCommand({ Bucket: PAGES_BUCKET, Key: key, Body: "x" })),
    ),
  );
  let renderWrite = false;
  try {
    await as("render").send(
      new PutObjectCommand({
        Bucket: PAGES_BUCKET,
        Key: "bills/tbl_selfcheckselfcheck000000/render/page-01.png",
        Body: "x",
      }),
    );
    renderWrite = true;
  } catch {
    renderWrite = false;
  }
  check("the render credential's write under */render/ succeeds", renderWrite);
  for (const bucket of ["pages", "working"]) {
    const name = bucket === "pages" ? PAGES_BUCKET : WORKING_BUCKET;
    let read = [];
    try {
      read = (await rootClient.send(new GetBucketLifecycleConfigurationCommand({ Bucket: name })))
        .Rules;
    } catch {
      read = [];
    }
    check(
      `the ${bucket} lifecycle rules read back exactly`,
      JSON.stringify(lifecycleLines(read)) ===
        JSON.stringify(lifecycleLines(lifecycle(bucket).Rules)),
    );
  }
  // Leave nothing of the self-check behind.
  const all = await rootClient.send(
    new ListObjectVersionsCommand({ Bucket: PAGES_BUCKET, Prefix: "bills/tbl_selfcheck" }),
  );
  for (const v of [...(all.Versions ?? []), ...(all.DeleteMarkers ?? [])]) {
    await rootClient.send(
      new DeleteObjectCommand({ Bucket: PAGES_BUCKET, Key: v.Key, VersionId: v.VersionId }),
    );
  }
  return results;
}

async function up() {
  const info = docker(["info", "--format", "{{.ServerVersion}}"]);
  if (info.status !== 0) {
    fail("Docker is not running. Start Docker Desktop (or the CI runner's Docker) and try again.");
  }
  docker(["rm", "-f", NAME]);
  const root = { accessKeyId: `root${secret(9)}`, secretAccessKey: secret(24) };
  const run = docker([
    "run",
    "-d",
    "--rm",
    "--name",
    NAME,
    "-e",
    `RUSTFS_ACCESS_KEY=${root.accessKeyId}`,
    "-e",
    `RUSTFS_SECRET_KEY=${root.secretAccessKey}`,
    "-p",
    "127.0.0.1::9000",
    RUSTFS_IMAGE,
  ]);
  if (run.status !== 0) fail(`could not start the container: ${run.stderr.trim()}`);
  const mapped = docker(["port", NAME, "9000/tcp"]).stdout.trim().split("\n")[0] ?? "";
  const port = mapped.slice(mapped.lastIndexOf(":") + 1);
  if (!/^\d+$/.test(port)) fail("could not read the mapped port");
  const endpoint = `http://127.0.0.1:${port}`;
  const rootClient = client(endpoint, root);
  let ready = false;
  for (let attempt = 0; attempt < 60 && !ready; attempt += 1) {
    try {
      await rootClient.send(new ListBucketsCommand({}));
      ready = true;
    } catch {
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  if (!ready) {
    docker(["rm", "-f", NAME]);
    fail("the server did not become ready in 60 seconds");
  }
  try {
    await rootClient.send(new CreateBucketCommand({ Bucket: PAGES_BUCKET }));
    await rootClient.send(
      new PutBucketVersioningCommand({
        Bucket: PAGES_BUCKET,
        VersioningConfiguration: { Status: "Enabled" },
      }),
    );
    await rootClient.send(new CreateBucketCommand({ Bucket: WORKING_BUCKET }));
    for (const [bucket, name] of [
      ["pages", PAGES_BUCKET],
      ["working", WORKING_BUCKET],
    ]) {
      await rootClient.send(
        new PutBucketLifecycleConfigurationCommand({
          Bucket: name,
          LifecycleConfiguration: lifecycle(bucket),
        }),
      );
    }
    const creds = {};
    for (const name of CREDENTIALS) {
      const credential = { accessKeyId: `ts${name}${secret(6)}`, secretAccessKey: secret(24) };
      const policyName = `hbc-ts-${name}`;
      await admin(
        endpoint,
        root,
        "PUT",
        "/rustfs/admin/v3/add-canned-policy",
        { name: policyName },
        policyFor(name),
      );
      await admin(
        endpoint,
        root,
        "PUT",
        "/rustfs/admin/v3/add-user",
        { accessKey: credential.accessKeyId },
        JSON.stringify({ secretKey: credential.secretAccessKey, status: "enabled" }),
      );
      await admin(endpoint, root, "PUT", "/rustfs/admin/v3/set-user-or-group-policy", {
        policyName,
        userOrGroup: credential.accessKeyId,
        isGroup: "false",
      });
      creds[name] = credential;
    }
    // The environment provisioning step's health probe object: a few bytes, no data.
    await rootClient.send(
      new PutObjectCommand({ Bucket: WORKING_BUCKET, Key: "health/probe", Body: "ok" }),
    );
    const results = await selfCheck(endpoint, root, creds);
    for (const r of results)
      console.log(`test-s3: self-check ${r.passed ? "passed" : "FAILED"}: ${r.name}`);
    if (results.some((r) => !r.passed)) {
      docker(["rm", "-f", NAME]);
      fail("the server does not enforce the policies the tests rely on (Q2: fall back to B)");
    }
    writeFileSync(
      FILE,
      JSON.stringify({
        endpoint,
        region: REGION,
        pagesBucket: PAGES_BUCKET,
        workingBucket: WORKING_BUCKET,
        container: NAME,
        image: RUSTFS_IMAGE,
        root,
        credentials: creds,
      }),
      { mode: 0o600 },
    );
    console.log(`test-s3: up on 127.0.0.1:${port} (connection written to .test-set-s3.json)`);
  } catch (error) {
    docker(["rm", "-f", NAME]);
    fail(`set-up failed: ${error instanceof Error ? error.message : "unknown"}`);
  }
}

function down() {
  docker(["rm", "-f", NAME]);
  if (existsSync(FILE)) rmSync(FILE);
  console.log("test-s3: removed");
}

const command =
  process.argv[1] && path.basename(process.argv[1]) === "test-s3.mjs" ? process.argv[2] : undefined;
if (command === "up") await up();
else if (command === "down") down();
else if (command !== undefined) fail("usage: test-s3.mjs up|down");

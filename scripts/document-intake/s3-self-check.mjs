// The intake bucket's helpers and self-check (document-intake code-generation Step 11), kept apart
// from scripts/document-intake/test-s3.mjs so the database tests can run the same self-check
// without running the set-up. Throwaway test credentials only.
import { createHash, createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetBucketLifecycleConfigurationCommand,
  GetBucketVersioningCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

const POLICIES = path.join(process.cwd(), "infra", "document-intake", "s3-policies");
/** The throwaway intake bucket. */
export const INTAKE_BUCKET = "hbc-di-intake";

/** The policy JSON of one credential, with the bucket name filled in. */
export function policyFor(name, bucket = INTAKE_BUCKET) {
  return readFileSync(path.join(POLICIES, `${name}.json`), "utf8").replaceAll(
    "${INTAKE_BUCKET}",
    bucket,
  );
}

/** The lifecycle configuration as stored in the repository. */
export function lifecycle() {
  return JSON.parse(readFileSync(path.join(POLICIES, "lifecycle.json"), "utf8"));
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
        r.AbortIncompleteMultipartUpload?.DaysAfterInitiation ?? "-",
      ].join("|"),
    )
    .sort();
}

const sha256 = (data) => createHash("sha256").update(data).digest("hex");
const hmac = (key, data) => createHmac("sha256", key).update(data).digest();

/** A signed call of the server's admin API (AWS Signature Version 4, service s3). */
export async function admin(endpoint, region, root, method, apiPath, query, body = "") {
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
  const scope = `${day}/${region}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n");
  let key = hmac(`AWS4${root.secretAccessKey}`, day);
  for (const part of [region, "s3", "aws4_request"]) key = hmac(key, part);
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

export function client(server, credentials) {
  return new S3Client({
    endpoint: server.endpoint,
    region: server.region,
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

export async function succeeds(promise) {
  try {
    await promise;
    return true;
  } catch {
    return false;
  }
}

/** The four checks: each line is a check and whether the server passed it. */
export async function selfCheck(server, root, creds, bucket = INTAKE_BUCKET) {
  const rootClient = client(server, root);
  const web = client(server, creds.web);
  const worker = client(server, creds.worker);
  const results = [];
  const check = (name, passed) => results.push({ name, passed: Boolean(passed) });
  const key = "intake/ses_selfcheckselfcheck0000000/fil_selfcheckselfcheck0000000/o";
  check(
    "the web credential's put succeeds",
    await succeeds(web.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: "x" }))),
  );
  check(
    "the web credential's listing is refused",
    await refused(web.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: "intake/" }))),
  );
  check(
    "the worker credential's put is refused",
    await refused(worker.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: "y" }))),
  );
  check(
    "the worker credential's listing succeeds",
    await succeeds(worker.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: "intake/" }))),
  );
  const versioning = await rootClient.send(new GetBucketVersioningCommand({ Bucket: bucket }));
  check("the intake bucket is not versioned", versioning.Status === undefined);
  let read = [];
  try {
    read = (await rootClient.send(new GetBucketLifecycleConfigurationCommand({ Bucket: bucket })))
      .Rules;
  } catch {
    read = [];
  }
  check(
    "the lifecycle rules read back exactly",
    JSON.stringify(lifecycleLines(read)) === JSON.stringify(lifecycleLines(lifecycle().Rules)),
  );
  await rootClient.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  const absent = "intake/ses_selfcheckselfcheck0000000/fil_absentabsentabsent000000/o";
  check(
    "the web credential's delete of an absent key succeeds",
    await succeeds(web.send(new DeleteObjectCommand({ Bucket: bucket, Key: absent }))),
  );
  check(
    "the web credential's batch delete of an absent key reports no error",
    await (async () => {
      try {
        const answer = await web.send(
          new DeleteObjectsCommand({
            Bucket: bucket,
            Delete: { Objects: [{ Key: absent }], Quiet: true },
          }),
        );
        return (answer.Errors ?? []).length === 0;
      } catch {
        return false;
      }
    })(),
  );
  return results;
}

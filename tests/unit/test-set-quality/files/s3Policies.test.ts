// Every file-area call of each credential's code path against that credential's bucket policy
// (founder decision on deviation 20; security-design section 1; infra/test-set/s3-policies). Each
// path runs over a recording view of one in-memory file area; every put, get, delete and list it
// makes is turned into the S3 action and resource it would need, and checked against the matching
// policy JSON with the policy's own wildcards and its `s3:prefix` condition. Only the job policy
// holds ListBucket. Synthetic data only.
import { readFileSync } from "node:fs";
import path from "node:path";
import type { ObjectStore } from "@/units/test-set-quality/files/objectStore";
import { bucketOf, HEALTH_PROBE_KEY } from "@/units/test-set-quality/files/keys";
import { InMemoryObjectStore } from "@/units/test-set-quality";
import { runQuarantineSweep } from "@/units/test-set-quality/jobs/quarantineSweep";
import { runWithdrawalRetry } from "@/units/test-set-quality/jobs/withdrawalRetry";
import { RenderJob } from "@/units/test-set-quality/render/renderJob";
import { DAY, handOver, ORIGINALS } from "../bolt25";
import { reconciledBill, SESSION_A } from "../bolt26";
import { FakeClock } from "../harness";
import {
  decide,
  fixture,
  OPS_A,
  OPS_B,
  redactedBill,
  registerConsented,
  scenario,
  uploadPage,
} from "../scenario";

type Credential = "web" | "job" | "export" | "render";
interface Call {
  readonly action: string;
  readonly key: string;
}

/** Records each call as the S3 action it needs (HEAD is allowed by GetObject). */
function recording(inner: ObjectStore, calls: Call[]): ObjectStore {
  const note = (action: string, key: string) => calls.push({ action, key });
  return {
    put: (k, b, o) => (note("s3:PutObject", k), inner.put(k, b, o)),
    get: (k, r) => (note("s3:GetObject", k), inner.get(k, r)),
    getBytes: (k, m) => (note("s3:GetObject", k), inner.getBytes(k, m)),
    exists: (k) => (note("s3:GetObject", k), inner.exists(k)),
    delete: (k) => (note("s3:DeleteObject", k), inner.delete(k)),
    list: (p) => (note("s3:ListBucket", p), inner.list(p)),
    listObjects: (p) => (note("s3:ListBucket", p), inner.listObjects(p)),
  };
}

interface Statement {
  readonly Effect: "Allow";
  readonly Action: readonly string[];
  readonly Resource: readonly string[];
  readonly Condition?: { readonly StringLike: { readonly "s3:prefix": readonly string[] } };
}

const policy = (name: Credential): readonly Statement[] =>
  (
    JSON.parse(
      readFileSync(path.join(process.cwd(), `infra/test-set/s3-policies/${name}.json`), "utf8"),
    ) as { Statement: Statement[] }
  ).Statement;

/** IAM's StringLike: `*` is any run of characters, `?` any one. */
function like(pattern: string, value: string): boolean {
  const re = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*")
    .replace(/\?/g, ".");
  return new RegExp(`^${re}$`).test(value);
}

const BUCKET_VAR = { pages: "${PAGES_BUCKET}", working: "${WORKING_BUCKET}" } as const;

/** True when the credential's policy allows the call. */
export function allowed(credential: Credential, call: Call): boolean {
  const bucket = BUCKET_VAR[bucketOf(call.key)];
  return policy(credential).some((s) => {
    if (!s.Action.includes(call.action)) return false;
    if (call.action === "s3:ListBucket") {
      if (!s.Resource.includes(`arn:aws:s3:::${bucket}`)) return false;
      const prefixes = s.Condition?.StringLike["s3:prefix"];
      return prefixes !== undefined && prefixes.some((p) => like(p, call.key));
    }
    return s.Resource.some((r) => like(r, `arn:aws:s3:::${bucket}/${call.key}`));
  });
}

const refusedOf = (credential: Credential, calls: readonly Call[]) =>
  calls.filter((c) => !allowed(credential, c));

describe("the policy evaluator", () => {
  it("grants ListBucket to the job credential only, and only for the swept prefixes", () => {
    for (const credential of ["web", "export", "render"] as const)
      expect(allowed(credential, { action: "s3:ListBucket", key: "uploads/" })).toBe(false);
    expect(allowed("job", { action: "s3:ListBucket", key: "uploads/" })).toBe(true);
    expect(allowed("job", { action: "s3:ListBucket", key: "health/" })).toBe(false);
    expect(allowed("web", { action: "s3:GetObject", key: HEALTH_PROBE_KEY })).toBe(true);
    expect(allowed("web", { action: "s3:PutObject", key: "exports/exp_x/1.tar" })).toBe(false);
    expect(allowed("export", { action: "s3:GetObject", key: "exports/exp_x/1.tar" })).toBe(false);
  });
});

describe("each credential's calls stay inside its policy", () => {
  it("web: uploads, page reads, the identifier check with an open upload, withdrawal, beta and parts", async () => {
    const clock = new FakeClock();
    const inner = new InMemoryObjectStore({ now: () => clock.now() });
    inner.seed(HEALTH_PROBE_KEY, Uint8Array.of(1));
    const web: Call[] = [];
    const exportCalls: Call[] = [];
    const h = scenario({
      files: recording(inner, web),
      exportFiles: recording(inner, exportCalls),
      usage: inner,
      clock,
      betaEnabled: true,
    });
    h.access.steppedUp.add(SESSION_A);
    await decide(h);
    // Uploads and a page read.
    const id = await redactedBill(h);
    await h.unit.readPage({ staffId: OPS_A, testBillId: id, page: 1 });
    // The identifier check finding an identifier, with an upload still open (deviation 20).
    const checked = await registerConsented(h);
    const first = await uploadPage(h, checked, 1, fixture("pages/page-01.png"), "png");
    expect(first.ok).toBe(true);
    const open = await h.unit.createUpload({
      staffId: OPS_A,
      testBillId: checked,
      pageNumber: 2,
      format: "png",
      totalBytes: 10,
      chunkCount: 1,
    });
    if (!open.ok) throw new Error(`upload: ${open.error.code}`);
    const found = await h.unit.confirmIdentifierCheck({
      staffId: OPS_B,
      testBillId: checked,
      outcome: "identifier-found",
    });
    expect(found.ok).toBe(true);
    // The open upload's chunk keys were deleted by name, never listed.
    expect(web).toContainEqual({
      action: "s3:DeleteObject",
      key: `uploads/${open.value.uploadId}/1`,
    });
    // A reconciled bill, its export built and served, then a withdrawal.
    const bill = await reconciledBill(h, 1);
    const started = await h.unit.startExport({
      staffId: OPS_A,
      staffSessionId: SESSION_A,
      testBillIds: [bill],
    });
    if (!started.ok) throw new Error(started.error.code);
    await h.unit.exportJob.runOnce();
    await h.unit.exportJob.idle();
    const part = await h.unit.readExportPart({
      staffId: OPS_A,
      staffSessionId: SESSION_A,
      exportId: started.value.exportId,
      part: 1,
    });
    if (!part.ok) throw new Error(part.error.code);
    await part.value.onComplete();
    expect((await h.unit.withdraw({ staffId: OPS_A, testBillId: bill })).ok).toBe(true);
    // The beta hand-over, the quarantine view and the health probe.
    const beta = await handOver(h, ORIGINALS.png());
    await h.unit.readQuarantinePage({ staffId: OPS_A, testBillId: beta.testBillId, page: 1 });
    await h.unit.health();

    expect(web.length).toBeGreaterThan(10);
    expect(web.filter((c) => c.action === "s3:ListBucket")).toEqual([]);
    expect(refusedOf("web", web)).toEqual([]);
    // The export build: pages read, its own key written.
    expect(exportCalls.map((c) => c.action).sort()).toContain("s3:PutObject");
    expect(refusedOf("export", exportCalls)).toEqual([]);

    // The job credential: the hourly sweep and the withdrawal retry, a week later.
    const job: Call[] = [];
    clock.advance(8 * DAY);
    await runQuarantineSweep({ store: h.store, files: recording(inner, job), clock });
    await runWithdrawalRetry({ store: h.store, files: recording(inner, job), clock });
    expect(job.some((c) => c.action === "s3:ListBucket")).toBe(true);
    expect(refusedOf("job", job)).toEqual([]);
  });

  it("render: the render job reads the original and writes and deletes its pictures only", async () => {
    const clock = new FakeClock();
    const inner = new InMemoryObjectStore({ now: () => clock.now() });
    const h = scenario({ files: inner, usage: inner, clock, betaEnabled: true });
    await decide(h);
    await handOver(h, fixture("pages/two-page.pdf"));
    const render: Call[] = [];
    const job = new RenderJob({
      store: h.store,
      files: recording(inner, render),
      renderer: h.renderer,
      clock,
    });
    await job.runOnce();
    await job.idle();
    expect(render.length).toBeGreaterThan(0);
    expect(refusedOf("render", render)).toEqual([]);
  });
});

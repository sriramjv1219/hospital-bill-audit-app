// Export for an accuracy run (code-generation Steps 50 and 51; CN-TQ2; BR11.3; NFR7.11, NFR14.5;
// security-design section 6; infrastructure R-12 to R-14): the start's checks and sizing, the
// background build in the runner's per-bill file shapes (Q8), the takeover, the stall limit, and
// the parts with step-up, checkAccess and R-14. In-memory store and file area, fake rules-access
// and clock. Synthetic stand-in pages only.
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { extract } from "tar-stream";
import type { ExportId, TestBillId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import {
  AnswerKeyFile,
  CoverageFile,
  LabelledBillFile,
} from "@/units/accuracy-runner/runner/model/billFiles";
import { billPageKey, exportKey } from "@/units/test-set-quality/files/keys";
import { REAL_BILL_EXPORT_NOTICE } from "@/units/test-set-quality/export/builder";
import { EXPORT_PART_BYTES, tarBytes } from "@/units/test-set-quality/model/runs";
import { captureLogs, type CapturedLogs } from "../../contracts/harness/logCapture";
import { syntheticSet } from "../bolt25";
import { codeOf, detailsOf, reconciledBill, SESSION_A, STALE_A } from "../bolt26";
import type { Harness } from "../harness";
import { decide, inSetBill, OPS_A, OPS_B, scenario, SUPPORT } from "../scenario";

const MIN = 60_000;
const SESSION_B = "sts_SyntheticSessionBBBBBB" as typeof SESSION_A;

let logs: CapturedLogs;
beforeEach(() => {
  logs = captureLogs();
});
afterEach(() => logs.stop());

async function withBills(n = 2, over: Parameters<typeof scenario>[0] = {}) {
  const h = scenario(over);
  h.access.steppedUp.add(SESSION_A).add(SESSION_B);
  await decide(h);
  const ids: TestBillId[] = [];
  for (let i = 0; i < n; i += 1) ids.push(await reconciledBill(h, i));
  return { h, ids: ids.sort() };
}

const start = (h: Harness, ids: readonly TestBillId[], staffId = OPS_A, session = SESSION_A) =>
  h.unit.startExport({ staffId, staffSessionId: session, testBillIds: [...ids] });

async function built(h: Harness, ids: readonly TestBillId[]): Promise<ExportId> {
  const s = await start(h, ids);
  if (!s.ok) throw new Error(`start: ${s.error.code}`);
  await h.unit.exportJob.runOnce();
  await h.unit.exportJob.idle();
  return s.value.exportId;
}

const archiveOf = async (h: Harness, id: ExportId) => {
  const r = await h.store.transaction("app", async (tx) => ok(await tx.archive(id)));
  if (!r.ok) throw new Error(r.error.code);
  return r.value;
};

const accuracyExports = async (h: Harness) => {
  const r = await h.store.transaction("export", async (tx) => ok(await tx.accuracyExports()));
  return r.ok ? r.value : [];
};

/** Reads a whole archive back into its files, by path. */
async function untar(bytes: Uint8Array): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>();
  const ex = extract();
  const done = new Promise<void>((resolve, reject) => {
    ex.on("entry", (header, stream, next) => {
      const parts: Buffer[] = [];
      stream.on("data", (c: unknown) => parts.push(c as Buffer));
      stream.on("end", () => {
        files.set(header.name, Buffer.concat(parts));
        next();
      });
    });
    ex.on("finish", () => resolve());
    ex.on("error", reject);
  });
  Readable.from([Buffer.from(bytes)]).pipe(ex as unknown as NodeJS.WritableStream);
  await done;
  return files;
}

/** Replaces a bill's first page with `size` made-up bytes, so an archive spans several parts. */
async function inflate(h: Harness, id: TestBillId, size: number): Promise<void> {
  const bytes = new Uint8Array(size).fill(0x41);
  h.files.seed(billPageKey(id, 1, "png"), bytes);
  const done = await h.store.transaction("app", async (tx) => {
    const page = (await tx.billFiles(id)).find((f) => f.pageNumber === 1 && f.kind === "redacted")!;
    const rest = (await tx.billFiles(id)).filter(
      (f) => f.pageNumber !== 1 && f.kind === "redacted",
    );
    await tx.deleteBillFiles(id, "redacted");
    await tx.insertBillFile({
      ...page,
      sizeBytes: size,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    });
    for (const f of rest) await tx.insertBillFile(f);
    return ok(undefined);
  });
  if (!done.ok) throw new Error(`inflate: ${done.error.code} ${done.error.reason}`);
}

describe("starting an export (BR11.3; security-design section 6)", () => {
  it("needs ops with a recent second factor; a refusal writes no entry and no archive", async () => {
    const { h, ids } = await withBills(1);
    expect(codeOf(await start(h, ids, OPS_A, STALE_A))).toBe("STEP_UP_REQUIRED");
    expect(codeOf(await h.unit.startExport({ staffId: OPS_A, testBillIds: ids }))).toBe(
      "STEP_UP_REQUIRED",
    );
    expect(codeOf(await start(h, ids, SUPPORT))).toBe("ROLE_DENIED");
    expect(h.access.entries.filter((e) => e.action === "export")).toEqual([]);
    expect(h.files.keys().filter((k) => k.startsWith("exports/"))).toEqual([]);
  });

  it("refuses REAL_BILLS_NOT_ALLOWED with no residency decision in force", async () => {
    const h = scenario();
    h.access.steppedUp.add(SESSION_A);
    const r = await start(h, ["tbl_SyntheticNoDecision001" as TestBillId]);
    expect(codeOf(r)).toBe("REAL_BILLS_NOT_ALLOWED");
  });

  it("refuses VALIDATION_FAILED naming synthetic, unreconciled and unknown bills", async () => {
    const { h, ids } = await withBills(1);
    const synthetic = (await syntheticSet(h))[0]!;
    const unreconciled = await inSetBill(h, 3);
    const unknown = "tbl_SyntheticUnknownBill01" as TestBillId;
    const r = await start(h, [ids[0]!, synthetic, unreconciled, unknown]);
    expect(codeOf(r)).toBe("VALIDATION_FAILED");
    expect((detailsOf(r)?.testBillIds as string[]).sort()).toEqual(
      [synthetic, unreconciled, unknown].sort(),
    );
  });

  it("refuses EXPORT_TOO_LARGE naming the size when the selection is over 2 GiB", async () => {
    const { h, ids } = await withBills(1);
    await h.store.transaction("app", async (tx) => {
      const page = (await tx.billFiles(ids[0]!))[0]!;
      for (let n = 100; n < 190; n += 1)
        await tx.insertBillFile({ ...page, pageNumber: n, sizeBytes: 25_000_000 });
      return ok(undefined);
    });
    const r = await start(h, ids);
    expect(codeOf(r)).toBe("EXPORT_TOO_LARGE");
    expect(detailsOf(r)?.sizeBytes as number).toBeGreaterThan(2 * 1024 ** 3);
  });

  it("writes one entry per bill, the archive building at generation 0, and one export per account (NFR14.5)", async () => {
    const { h, ids } = await withBills(2);
    const r = await start(h, ids);
    if (!r.ok) throw new Error(r.error.code);
    expect(h.access.entries.filter((e) => e.action === "export")).toEqual(
      ids.map((id) => ({ staffId: OPS_A, action: "export", targetType: "export", targetId: id })),
    );
    expect(await archiveOf(h, r.value.exportId)).toMatchObject({
      state: "building",
      generation: 0,
      attempts: 0,
      createdBy: OPS_A,
    });
    expect(codeOf(await start(h, ids))).toBe("ALREADY_IN_FORCE");
    // Another account may start its own.
    expect((await start(h, ids, OPS_B, SESSION_B)).ok).toBe(true);
  });
});

describe("building the archive (security-design section 6; Q8)", () => {
  it("streams the runner's per-bill files with the REAL_BILL_EXPORT manifest, exact size and SHA-256", async () => {
    const { h, ids } = await withBills(2);
    const exportId = await built(h, ids);
    const archive = await archiveOf(h, exportId);
    expect(archive).toMatchObject({ state: "ready", readyGeneration: 1, partCount: 1 });
    const key = exportKey(exportId, 1);
    const bytes = await h.files.getBytes(key, 64 * 1024 * 1024);
    if (!bytes.ok) throw new Error(bytes.error.code);
    expect(bytes.value.byteLength).toBe(archive?.sizeBytes);
    expect(createHash("sha256").update(bytes.value).digest("hex")).toBe(archive?.sha256);
    const files = await untar(bytes.value);
    expect(JSON.parse(files.get("manifest.json")!.toString())).toEqual({
      schemaVersion: 1,
      notice: REAL_BILL_EXPORT_NOTICE,
      testBillIds: ids,
    });
    expect(tarBytes([...files.values()].map((f) => f.byteLength))).toBe(archive?.sizeBytes);
    for (const id of ids) {
      const prefix = `bills/${id}`;
      expect(files.has(`${prefix}/generator-inputs.json`)).toBe(false);
      const json = (name: string) =>
        JSON.parse(files.get(`${prefix}/${name}`)!.toString()) as unknown;
      const key = AnswerKeyFile.parse(json("answer-key.json"));
      expect(key.testBillId).toBe(id);
      for (const page of key.pages) expect(files.has(`${prefix}/${page.file}`)).toBe(true);
      expect(LabelledBillFile.safeParse(json("labelled-bill.json")).success).toBe(true);
      expect(CoverageFile.parse(json("coverage.json"))).toMatchObject({
        testBillId: id,
        state: "kerala",
        format: "pdf",
        captureQuality: "digital",
      });
      const page = await h.files.getBytes(billPageKey(id, 1, "png"), 64 * 1024 * 1024);
      expect(
        page.ok && Buffer.from(page.value).equals(files.get(`${prefix}/pages/page-01.png`)!),
      ).toBe(true);
    }
    expect(await accuracyExports(h)).toEqual([
      {
        exportId,
        testBillIds: ids,
        sha256: archive?.sha256,
        exportedBy: OPS_A,
        exportedAt: archive?.builtAt,
      },
    ]);
    expect(h.unit.exportJob.outcomes).toEqual(["ready"]);
  });

  it("a withdrawal before the claim leaves nothing to build", async () => {
    const { h, ids } = await withBills(1);
    const s = await start(h, ids);
    if (!s.ok) throw new Error(s.error.code);
    expect((await h.unit.withdraw({ staffId: OPS_A, testBillId: ids[0]! })).ok).toBe(true);
    await h.unit.exportJob.runOnce();
    await h.unit.exportJob.idle();
    expect((await archiveOf(h, s.value.exportId))?.state).toBe("withdrawn");
    expect(h.unit.exportJob.outcomes).toEqual([]);
    expect(await accuracyExports(h)).toEqual([]);
  });

  it("a withdrawal during the stream loses the build: no ready archive, no AccuracyExport, no file", async () => {
    const seen: { target?: TestBillId } = {};
    let once = false;
    const { h, ids } = await withBills(1, {
      exportHooks: {
        duringStream: async () => {
          if (once || !seen.target) return;
          once = true;
          const testBillId = seen.target;
          expect((await h.unit.withdraw({ staffId: OPS_A, testBillId })).ok).toBe(true);
        },
      },
    });
    seen.target = ids[0];
    const exportId = await built(h, ids);
    expect((await archiveOf(h, exportId))?.state).toBe("withdrawn");
    expect(h.unit.exportJob.outcomes).toEqual(["lost"]);
    expect(await accuracyExports(h)).toEqual([]);
    expect(h.files.keys().filter((k) => k.startsWith("exports/"))).toEqual([]);
  });

  it("a build taken over after 30 minutes without progress deletes only its own key", async () => {
    let tookOver = false;
    const ref: { h?: Harness } = {};
    const { h, ids } = await withBills(1, {
      exportHooks: {
        duringStream: async () => {
          if (tookOver || !ref.h) return;
          tookOver = true;
          ref.h.clock.advance(31 * MIN);
          await ref.h.unit.exportJob.runOnce();
        },
      },
    });
    ref.h = h;
    await inflate(h, ids[0]!, 2 * 1024 * 1024);
    const exportId = await built(h, ids);
    expect([...h.unit.exportJob.outcomes].sort()).toEqual(["lost", "ready"]);
    expect(await archiveOf(h, exportId)).toMatchObject({
      state: "ready",
      readyGeneration: 2,
      attempts: 2,
    });
    expect(h.files.keys().filter((k) => k.startsWith("exports/"))).toEqual([
      exportKey(exportId, 2),
    ]);
    expect(logs.alerts().map((a) => a.event)).toEqual(["alert.test-set.export-stale"]);
  });

  it("a third stall moves the archive to failed and raises (j)", async () => {
    const { h, ids } = await withBills(1, {
      exportHooks: {
        beforeStream: async () => {
          throw new Error("made-up fault");
        },
      },
    });
    const s = await start(h, ids);
    if (!s.ok) throw new Error(s.error.code);
    for (let i = 0; i < 3; i += 1) {
      await h.unit.exportJob.runOnce();
      await h.unit.exportJob.idle();
      h.clock.advance(31 * MIN);
    }
    expect((await archiveOf(h, s.value.exportId))?.state).toBe("building");
    await h.unit.exportJob.runOnce();
    expect(await archiveOf(h, s.value.exportId)).toMatchObject({ state: "failed", attempts: 3 });
    expect(logs.alerts().map((a) => a.event)).toContain("alert.test-set.export-failed");
    expect(h.files.keys().filter((k) => k.startsWith("exports/"))).toEqual([]);
  });
});

describe("serving parts (CN-TQ2; R-13, R-14)", () => {
  it("answers the state to its account only; any other account is NOT_FOUND", async () => {
    const { h, ids } = await withBills(1);
    const exportId = await built(h, ids);
    const view = await h.unit.readExport({ staffId: OPS_A, staffSessionId: SESSION_A, exportId });
    expect(view.ok && view.value).toMatchObject({
      state: "ready",
      bills: 1,
      partCount: 1,
      partsServed: [],
    });
    expect(
      codeOf(await h.unit.readExport({ staffId: OPS_B, staffSessionId: SESSION_B, exportId })),
    ).toBe("NOT_FOUND");
    expect(codeOf(await h.unit.readExport({ staffId: OPS_A, exportId }))).toBe("NOT_SIGNED_IN");
    expect(h.access.entries.filter((e) => e.action === "read")).toEqual([]);
  });

  it("part 1 needs a fresh second factor and writes one download entry; later parts use checkAccess", async () => {
    const { h, ids } = await withBills(1);
    await inflate(h, ids[0]!, EXPORT_PART_BYTES + 1000);
    const exportId = await built(h, ids);
    const archive = await archiveOf(h, exportId);
    expect(archive?.partCount).toBe(2);
    const part = (n: number, session = SESSION_A) =>
      h.unit.readExportPart({ staffId: OPS_A, staffSessionId: session, exportId, part: n });
    expect(codeOf(await part(1, STALE_A))).toBe("STEP_UP_REQUIRED");
    const one = await part(1);
    if (!one.ok) throw new Error(one.error.code);
    expect(one.value).toMatchObject({ part: 1, partCount: 2 });
    expect(one.value.bytes.byteLength).toBe(EXPORT_PART_BYTES);
    expect(h.access.entries.filter((e) => e.action === "download")).toEqual([
      { staffId: OPS_A, action: "download", targetType: "export", targetId: exportId },
    ]);
    // R-14: a part not completed is not recorded.
    expect((await archiveOf(h, exportId))?.partsServed).toBe("");
    await one.value.onComplete();
    expect((await archiveOf(h, exportId))?.partsServed).toBe("01");
    // Part 2 is checked with checkAccess and the 10-minute window, and writes nothing.
    h.access.steppedUp.delete(SESSION_A);
    expect(codeOf(await part(2))).toBe("STEP_UP_REQUIRED");
    h.access.steppedUp.add(SESSION_A);
    const two = await part(2);
    if (!two.ok) throw new Error(two.error.code);
    expect(two.value.bytes.byteLength).toBe((archive?.sizeBytes ?? 0) - EXPORT_PART_BYTES);
    expect(h.access.checkCalls.at(-1)).toMatchObject({
      action: "download",
      stepUpWithinSeconds: 600,
    });
    expect(h.access.entries.filter((e) => e.action === "download")).toHaveLength(1);
    expect(codeOf(await part(3))).toBe("NOT_FOUND");
    // The last part completes the download: the file is deleted and the archive answers NOT_FOUND.
    await two.value.onComplete();
    expect((await archiveOf(h, exportId))?.state).toBe("downloaded");
    expect(h.files.keys().filter((k) => k.startsWith("exports/"))).toEqual([]);
    expect(codeOf(await part(1))).toBe("NOT_FOUND");
  });

  it("an aborted send records nothing, and the part may be fetched again (R-14)", async () => {
    const { h, ids } = await withBills(1);
    const exportId = await built(h, ids);
    const first = await h.unit.readExportPart({
      staffId: OPS_A,
      staffSessionId: SESSION_A,
      exportId,
      part: 1,
    });
    expect(first.ok).toBe(true);
    // The route never calls onComplete for an aborted response.
    expect((await archiveOf(h, exportId))?.state).toBe("ready");
    const again = await h.unit.readExportPart({
      staffId: OPS_A,
      staffSessionId: SESSION_A,
      exportId,
      part: 1,
    });
    if (!again.ok) throw new Error(again.error.code);
    await again.value.onComplete();
    expect((await archiveOf(h, exportId))?.state).toBe("downloaded");
  });

  it("answers NOT_FOUND after expiresAt, after a withdrawal, and for another account", async () => {
    const { h, ids } = await withBills(1);
    const exportId = await built(h, ids);
    const part = (staffId = OPS_A, session = SESSION_A) =>
      h.unit.readExportPart({ staffId, staffSessionId: session, exportId, part: 1 });
    expect(codeOf(await part(OPS_B, SESSION_B))).toBe("NOT_FOUND");
    h.clock.advance(60 * MIN);
    expect(codeOf(await part())).toBe("NOT_FOUND");
    const view = await h.unit.readExport({ staffId: OPS_A, staffSessionId: SESSION_A, exportId });
    expect(view.ok && view.value.state).toBe("expired");
    const fresh = await withBills(1);
    const second = await built(fresh.h, fresh.ids);
    expect((await fresh.h.unit.withdraw({ staffId: OPS_A, testBillId: fresh.ids[0]! })).ok).toBe(
      true,
    );
    expect(
      codeOf(
        await fresh.h.unit.readExportPart({
          staffId: OPS_A,
          staffSessionId: SESSION_A,
          exportId: second,
          part: 1,
        }),
      ),
    ).toBe("NOT_FOUND");
  });
});

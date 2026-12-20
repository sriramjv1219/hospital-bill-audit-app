import "@/units/test-set-quality/boundary";
import { pack, type Pack } from "tar-stream";
import type { Result } from "@/contracts/types/errors";
import type { ExportId, TestBillId } from "@/contracts/types/ids";
import type { LabelledBillValidator } from "@/contracts/types/interfaces/units";
import { ok } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import type { TestSetClock } from "@/units/test-set-quality/boundary";
import { billPageKey, exportKey } from "@/units/test-set-quality/files/keys";
import type { ObjectStore } from "@/units/test-set-quality/files/objectStore";
import type { ExportArchiveRecord } from "@/units/test-set-quality/model/entities";
import { applySettlements, inSubmissionOrder } from "@/units/test-set-quality/model/labels";
import { newRecordId } from "@/units/test-set-quality/model/recordIds";
import { MAX_EXPORT_BYTES, partCountOf, tarBytes } from "@/units/test-set-quality/model/runs";
import type { TestSetStore, TestSetTx } from "@/units/test-set-quality/store/store";

/*
 * Building one export archive (security-design section 6; functional-spec W12 "the real-bill export
 * format"; BR11.3; infrastructure R-03, R-12 to R-14; code-generation Step 50). Runs as a background
 * task of the export-claim job, under the export role and the export file credential. It:
 *
 * 1. reads the stored selection and, per bill, its redacted pages and reconciled label (the first
 *    label with every settlement applied);
 * 2. streams `exports/<exportId>/<generation>.tar` to the key of its own generation, computing the
 *    SHA-256 on the way, with the exact length known before the first byte (every entry's size is
 *    known, so the tar's size is exact);
 * 3. refreshes `lastProgressAt` at least once a minute; a refresh that finds the archive taken over
 *    or closed stops the stream;
 * 4. finishes in one transaction: the archive row locked, then the bills locked and checked, then
 *    `ready` and the AccuracyExport row.
 *
 * A build that loses deletes only its own key. When it lost because a bill left the set, it sets
 * the archive `withdrawn` (only while `building` at its generation) and writes the DeletionEvent
 * `archive-withdrawn`. A fault leaves the archive `building`: the claim takes it over after 30
 * minutes, and after 3 claims it is `failed` (R-12).
 *
 * The archive holds IDs, page bytes, labels and coverage only; nothing of it is ever logged.
 */

/** The notice of a real-bill export, in place of the runner's synthetic notice (functional-spec W12). */
export const REAL_BILL_EXPORT_NOTICE = "REAL_BILL_EXPORT";
/** A build refreshes its progress at least this often (security-design section 6: once a minute). */
export const PROGRESS_EVERY_MS = 30_000;
/** An archive is downloadable for one hour after it is built (security-design section 6). */
export const READY_FOR_MS = 60 * 60 * 1000;

/** Test seams: called at the named points of a build, so a race test can inject a withdrawal. */
export interface BuilderHooks {
  /** After the selection and labels are read, before the stream starts. */
  readonly beforeStream?: () => Promise<void>;
  /** After the first entry is written into the stream. */
  readonly duringStream?: () => Promise<void>;
  /** Inside the final transaction, after the archive row is locked. */
  readonly afterArchiveLock?: () => Promise<void>;
  /** Inside the final transaction, after the bills are checked and before `ready` is set. */
  readonly afterBillCheck?: () => Promise<void>;
  /** Inside the final transaction, after `ready` and the AccuracyExport row, before the commit. */
  readonly beforeCommit?: () => Promise<void>;
}

/** What a build needs. */
export interface BuilderDeps {
  readonly store: TestSetStore;
  /** The export file credential's view: `bills/` read, `exports/` write and delete. */
  readonly files: ObjectStore;
  readonly clock: TestSetClock;
  readonly validateLabelledBill: LabelledBillValidator;
  readonly hooks?: BuilderHooks;
}

/** How a build ended. */
export type BuildOutcome = "ready" | "withdrawn" | "lost" | "failed";

/** One file of the archive: its path, exact size and where its bytes come from. */
type Entry =
  | { readonly name: string; readonly size: number; readonly bytes: Uint8Array }
  | { readonly name: string; readonly size: number; readonly key: string };

/** One entry's writable side, as the pack hands it out. */
type Sink = ReturnType<Pack["entry"]>;

/** Why a build stopped early. */
class BuildStopped extends Error {
  constructor(readonly outcome: "withdrawn" | "lost" | "failed") {
    super(`build ${outcome}`);
    this.name = "BuildStopped";
  }
}

const two = (n: number) => String(n).padStart(2, "0");
const jsonBytes = (value: unknown) =>
  new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`);
const iso = (clock: TestSetClock) => new Date(clock.now()).toISOString();

/**
 * The archive's files, in archive order (functional-spec W12): `manifest.json`, then per bill in
 * ID order its pages, `answer-key.json`, `labelled-bill.json` and `coverage.json`. No
 * `generator-inputs.json`: real bills have none. Answers `withdrawn` when a bill is no longer in
 * the set, and `failed` when a bill's stored label cannot be reconciled (a store fault).
 */
export async function archiveEntries(
  tx: TestSetTx,
  exportId: ExportId,
  validate: LabelledBillValidator,
): Promise<Result<Entry[]> | { ok: false; outcome: "withdrawn" | "failed" }> {
  const billIds = await tx.archiveBillIds(exportId);
  if (billIds.length === 0) return { ok: false, outcome: "failed" };
  const entries: Entry[] = [];
  const manifest = jsonBytes({
    schemaVersion: 1,
    notice: REAL_BILL_EXPORT_NOTICE,
    testBillIds: [...billIds].sort(),
  });
  entries.push({ name: "manifest.json", size: manifest.byteLength, bytes: manifest });
  for (const id of [...billIds].sort()) {
    const bill = await tx.bill(id);
    if (!bill || bill.state !== "in-set" || bill.withdrawnAt !== undefined) {
      return { ok: false, outcome: "withdrawn" };
    }
    const pages = (await tx.billFiles(id))
      .filter((f) => f.kind === "redacted")
      .sort((a, b) => a.pageNumber - b.pageNumber);
    const labels = inSubmissionOrder(await tx.labels(id));
    const reconciliation = await tx.reconciliation(id);
    if (pages.length === 0 || labels.length < 2 || !reconciliation) {
      return { ok: false, outcome: "failed" };
    }
    const [first, second] = labels as [(typeof labels)[0], (typeof labels)[0]];
    const reconciled = applySettlements({
      testBillId: id,
      first,
      second,
      settlements: reconciliation.settlements,
      validate,
    });
    if (!reconciled.ok) return { ok: false, outcome: "failed" };
    const fileOf = new Map<number, string>();
    const prefix = `bills/${id}`;
    for (const page of pages) {
      const format = page.fileFormat === "pdf" ? "pdf" : "png";
      const file = `pages/page-${two(page.pageNumber)}.${format}`;
      fileOf.set(page.pageNumber, file);
      entries.push({
        name: `${prefix}/${file}`,
        size: page.sizeBytes,
        key: billPageKey(id, page.pageNumber, format),
      });
    }
    const answerKey = jsonBytes({
      schemaVersion: 1,
      testBillId: id,
      pages: reconciled.value.pageLines.map((p) => ({
        pageNumber: p.pageNumber,
        file: fileOf.get(p.pageNumber) ?? `pages/page-${two(p.pageNumber)}.pdf`,
        lines: p.lines.map((l) => ({ cells: l.cells, features: l.features })),
      })),
    });
    const labelled = jsonBytes({
      schemaVersion: 1,
      testBillId: id,
      labelledBill: reconciled.value.labelledBill,
      issueLabels: reconciled.value.issueLabels,
    });
    const coverage = jsonBytes({
      schemaVersion: 1,
      testBillId: id,
      state: bill.coverage.indianState,
      hospitalType: bill.coverage.hospitalType,
      procedure: bill.coverage.procedureType,
      format: bill.coverage.documentFormat,
      captureQuality: bill.coverage.captureQuality,
    });
    entries.push({
      name: `${prefix}/answer-key.json`,
      size: answerKey.byteLength,
      bytes: answerKey,
    });
    entries.push({
      name: `${prefix}/labelled-bill.json`,
      size: labelled.byteLength,
      bytes: labelled,
    });
    entries.push({ name: `${prefix}/coverage.json`, size: coverage.byteLength, bytes: coverage });
  }
  return ok(entries);
}

/** Writes one chunk into a tar entry, waiting while the pack is full; throws once it is closed. */
async function writeChunk(target: Sink, chunk: Uint8Array): Promise<void> {
  if (target.destroyed) throw new BuildStopped("failed");
  if (target.write(chunk)) return;
  await new Promise<void>((resolve, reject) => {
    const settle = (error?: unknown) => {
      target.off("drain", onDrain);
      target.off("close", onClose);
      target.off("error", onClose);
      if (error) reject(error);
      else resolve();
    };
    const onDrain = () => settle();
    const onClose = () => settle(new BuildStopped("failed"));
    target.on("drain", onDrain);
    target.on("close", onClose);
    target.on("error", onClose);
  });
}

/** Fills the pack with every entry, in order; the reader of the pack drives the pace. */
async function fill(
  tar: Pack,
  entries: readonly Entry[],
  deps: BuilderDeps,
  mtime: Date,
  onProgress: () => Promise<void>,
): Promise<void> {
  let first = true;
  for (const entry of entries) {
    await new Promise<void>((resolve, reject) => {
      const sink = tar.entry(
        { name: entry.name, size: entry.size, mode: 0o644, mtime, type: "file" },
        (error) => (error ? reject(error) : resolve()),
      );
      sink.on("error", () => undefined); // its error reaches the entry callback
      const write = async () => {
        if ("bytes" in entry) {
          await writeChunk(sink, entry.bytes);
        } else {
          const source = await deps.files.get(entry.key);
          if (!source.ok) throw new BuildStopped("failed");
          for await (const chunk of source.value) {
            await writeChunk(sink, chunk);
            await onProgress();
          }
        }
        sink.end(undefined);
      };
      write().catch((error: unknown) => {
        sink.destroy(error instanceof Error ? error : new Error("entry"));
        reject(error);
      });
    });
    await onProgress();
    if (first) {
      first = false;
      await deps.hooks?.duringStream?.();
    }
  }
  tar.finalize();
}

/** Streams the pack out as chunks for the file area's put. */
async function* chunksOf(tar: Pack): AsyncGenerator<Uint8Array> {
  for await (const chunk of tar) yield chunk as Uint8Array;
}

/** Marks a lost build `withdrawn` (only while building at its generation) with its event. */
async function markWithdrawn(deps: BuilderDeps, archive: ExportArchiveRecord): Promise<void> {
  const at = iso(deps.clock);
  await deps.store.transaction("export", async (tx) => {
    const marked = await tx.markArchiveLost(archive.exportId, archive.generation, "withdrawn", at);
    if (marked) {
      await tx.insertDeletionEvent({
        eventId: newRecordId("deletionEvent"),
        kind: "archive-withdrawn",
        at,
      });
    }
    return ok(marked);
  });
}

/** True while the archive is still `building` at this build's generation (or it cannot be told). */
async function stillMine(deps: BuilderDeps, archive: ExportArchiveRecord): Promise<boolean> {
  const now = await deps.store.transaction("export", async (tx) =>
    ok(await tx.archive(archive.exportId)),
  );
  if (!now.ok) return true;
  return now.value?.state === "building" && now.value.generation === archive.generation;
}

/**
 * Builds the archive a claim returned, at that claim's generation. Never throws: every way it ends
 * is answered, and its own key is deleted whenever it does not end `ready`.
 */
export async function buildArchive(
  deps: BuilderDeps,
  archive: ExportArchiveRecord,
): Promise<BuildOutcome> {
  const { exportId, generation } = archive;
  const key = exportKey(exportId, generation);
  let wrote = false;
  const finish = async (reached: BuildOutcome): Promise<BuildOutcome> => {
    // A fault while the archive is no longer this build's (withdrawn or taken over meanwhile, so a
    // page may already be gone) is a lost build, not a failed one.
    const outcome = reached === "failed" && !(await stillMine(deps, archive)) ? "lost" : reached;
    if (outcome !== "ready" && wrote) await deps.files.delete(key);
    if (outcome === "withdrawn") await markWithdrawn(deps, archive);
    log("test-set.export", { step: "test-set-export-build", testSetOutcome: outcome, count: 1 });
    return outcome;
  };
  try {
    type Read = { readonly stopped: "withdrawn" | "failed" } | { readonly entries: Entry[] };
    const read = await deps.store.transaction("export", async (tx): Promise<Result<Read>> => {
      const entries = await archiveEntries(tx, exportId, deps.validateLabelledBill);
      if (!entries.ok && "outcome" in entries) return ok({ stopped: entries.outcome });
      if (!entries.ok) return entries;
      return ok({ entries: entries.value });
    });
    if (!read.ok) return await finish("failed");
    if ("stopped" in read.value) return await finish(read.value.stopped);
    const entries = read.value.entries;
    const sizeBytes = tarBytes(entries.map((e) => e.size));
    if (sizeBytes > MAX_EXPORT_BYTES) return await finish("failed");
    await deps.hooks?.beforeStream?.();

    let lastProgress = deps.clock.now();
    const onProgress = async () => {
      const now = deps.clock.now();
      if (now - lastProgress < PROGRESS_EVERY_MS) return;
      lastProgress = now;
      const refreshed = await deps.store.transaction("export", async (tx) =>
        ok(await tx.refreshArchive(exportId, generation, new Date(now).toISOString())),
      );
      if (!refreshed.ok) throw new BuildStopped("failed");
      if (!refreshed.value) throw new BuildStopped("lost");
    };

    const tar = pack();
    tar.on("error", () => undefined); // a stopped pack is answered through the put and the fill
    const filled = fill(tar, entries, deps, new Date(archive.createdAt), onProgress);
    // A fill that stops ends the pack with its reason, so the put stops too.
    filled.catch((error: unknown) =>
      tar.destroy(error instanceof Error ? error : new Error("fill")),
    );
    wrote = true;
    const put = await deps.files.put(
      key,
      { stream: chunksOf(tar), sizeBytes },
      { contentType: "application/x-tar" },
    );
    // A put that ended early (a file-area fault) leaves the fill waiting: close the pack to end it.
    if (!tar.destroyed) tar.destroy(new BuildStopped("failed"));
    const fillAnswer = await filled.then(
      () => undefined,
      (error: unknown) => error,
    );
    if (fillAnswer instanceof BuildStopped) return await finish(fillAnswer.outcome);
    if (fillAnswer !== undefined || !put.ok) return await finish("failed");
    if (put.value.sizeBytes !== sizeBytes) return await finish("failed");
    const sha256 = put.value.sha256;

    // The final transaction (security-design section 6): archive lock, bill check, ready.
    const builtAt = iso(deps.clock);
    const final = await deps.store.transaction(
      "export",
      async (tx): Promise<Result<BuildOutcome>> => {
        const locked = await tx.lockArchive(exportId);
        if (!locked || locked.state !== "building" || locked.generation !== generation) {
          return ok("lost");
        }
        await deps.hooks?.afterArchiveLock?.();
        const bills = await tx.lockArchiveBills(exportId);
        const ids = await tx.archiveBillIds(exportId);
        if (bills.length !== ids.length || bills.some((b) => b.state !== "in-set")) {
          return ok("withdrawn");
        }
        await deps.hooks?.afterBillCheck?.();
        const marked = await tx.markArchiveReady(exportId, generation, {
          sizeBytes,
          partCount: partCountOf(sizeBytes),
          sha256,
          builtAt,
          expiresAt: new Date(Date.parse(builtAt) + READY_FOR_MS).toISOString(),
        });
        if (!marked) return ok("lost");
        await tx.insertAccuracyExport({
          exportId,
          testBillIds: [...ids].sort() as TestBillId[],
          sha256,
          exportedBy: archive.createdBy,
          exportedAt: builtAt,
        });
        await deps.hooks?.beforeCommit?.();
        return ok("ready");
      },
    );
    if (!final.ok) return await finish("failed");
    return await finish(final.value);
  } catch (error) {
    if (error instanceof BuildStopped) return finish(error.outcome);
    return finish("failed");
  }
}

// Business-logic tests for completion (code-generation Step 20; W4; BR2.3, BR2.4, BR3.4, BR3.7,
// BR3.8, BR3.10, BR6.2, BR8.2; reliability-design section 3, completion steps 1 to 10; R-01,
// R-03, R-13, R-04; S1, S5, S9). The renderer is the scripted fake; synthetic bytes only.
import type { FileId } from "@/contracts/types/ids";
import { MAX_SPLIT_ATTEMPTS } from "@/units/document-intake/files/keys";
import { PERMIT_LEASE_MS } from "@/units/document-intake/render/permits";
import { captureLogs } from "../../contracts/harness/logCapture";
import {
  okRun,
  outcomeRun,
  SESSION,
  sessionOf,
  setUp,
  syntheticFile,
  type Harness,
} from "./harness";

const partKeys = (h: Harness, fileId: FileId, attempt: number) =>
  h.bytes.keysOf(SESSION, fileId).filter((k) => k.includes(`/a${attempt}/`));
const sourceKeys = (h: Harness, fileId: FileId) =>
  h.bytes.keysOf(SESSION, fileId).filter((k) => k.includes("/c/") || k.endsWith("/o"));

async function ready(h: Harness, file = syntheticFile("pdf", 5_000), more = {}) {
  await h.stage();
  return h.upload(file, more);
}

/** Holds the n-th call of a byte-store operation until `release` is called. */
function holdCall(h: Harness, op: "putStream" | "deleteKeys" | "joinChunks", nth = 1) {
  let seen = 0;
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  let reached!: () => void;
  const arrived = new Promise<void>((r) => {
    reached = r;
  });
  h.bytes.before = (called) => {
    if (called !== op) return undefined;
    seen += 1;
    if (seen !== nth) return undefined;
    reached();
    return gate;
  };
  return { release, arrived };
}

describe("a good completion (S1, BR3.8, BR6.2)", () => {
  it("cuts a 12-page PDF headed FINAL BILL into 12 waiting pages, typed final-bill, keeping only the parts", async () => {
    const h = setUp();
    h.state.script = okRun(12, "FINAL BILL  Synthetic Hospital");
    const fileId = await ready(h);
    expect(await h.complete(fileId)).toEqual({ ok: true, value: undefined });
    const file = await h.record(fileId);
    expect(file).toMatchObject({
      uploadState: "complete",
      pageCount: 12,
      splitAttempt: 1,
      documentType: "final-bill",
      typeSource: "pdf-words",
    });
    const pages = await h.pagesOf(fileId);
    expect(pages.map((p) => p.pageNumber)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(pages.every((p) => p.readState === "waiting")).toBe(true);
    expect(partKeys(h, fileId, 1)).toHaveLength(12);
    expect(sourceKeys(h, fileId)).toEqual([]);
  });

  it("sends the renderer the joined original, the request ID and the 60-page bound", async () => {
    const h = setUp();
    const original = syntheticFile("pdf", 5_000, 7);
    const fileId = await ready(h, original);
    await h.complete(fileId);
    const seen = h.transport.seen[0];
    expect(seen.header).toMatchObject({ mode: "intake-cut", maxPages: 60 });
    expect(seen.header.requestId).toMatch(/^req_/);
    expect(seen.password).toBe("");
    expect(Buffer.from(seen.file).equals(Buffer.from(original))).toBe(true);
  });

  it("types a photo from its file name and gives the type to the photos of its document (BR6.2)", async () => {
    const h = setUp();
    await h.stage();
    h.state.script = okRun(1, "", "jpeg");
    const first = await h.upload(syntheticFile("jpeg", 800, 1), {
      fileName: "IMG_0042.jpg",
      groupingKey: "cam",
    });
    expect((await h.complete(first)).ok).toBe(true);
    expect(await h.record(first)).toMatchObject({
      documentType: "unclassified-bill",
      typeSource: "none",
    });
    const second = await h.upload(syntheticFile("jpeg", 800, 2), {
      fileName: "pharmacy bill 2.jpg",
      groupingKey: "cam",
    });
    expect((await h.complete(second)).ok).toBe(true);
    for (const id of [first, second]) {
      expect(await h.record(id)).toMatchObject({
        documentType: "pharmacy-bill",
        typeSource: "file-name",
      });
    }
  });

  it("answers success again on a retried completion without a second cut (S9, BR3.10)", async () => {
    const h = setUp();
    const fileId = await ready(h);
    await h.complete(fileId);
    expect(await h.complete(fileId)).toEqual({ ok: true, value: undefined });
    expect(h.transport.opened).toBe(1);
  });

  it("retries a memory breach once in a fresh renderer on the same attempt (BR3.7)", async () => {
    const h = setUp();
    const good = okRun(2);
    h.state.script = (run, request) => (run === 1 ? { memory: true } : good(run, request));
    const fileId = await ready(h);
    expect((await h.complete(fileId)).ok).toBe(true);
    expect(h.transport.opened).toBe(2);
    expect((await h.record(fileId))?.splitAttempt).toBe(1);
  });
});

describe("refusals that end the file (BR3.7, BR2.3, BR2.4, BR8.2)", () => {
  it.each([
    ["damaged", outcomeRun("damaged"), "FILE_DAMAGED"],
    ["a second memory breach", () => ({ memory: true as const }), "FILE_DAMAGED"],
    ["too many pages", outcomeRun("too-many-pages"), "LIMIT_PAGES"],
  ])("refuses %s and leaves no key", async (_name, script, code) => {
    const h = setUp();
    h.state.script = script;
    const fileId = await ready(h);
    const answer = await h.complete(fileId);
    expect(!answer.ok && answer.error.code).toBe(code);
    expect(await h.record(fileId)).toMatchObject({ uploadState: "refused", refusalCode: code });
    expect(h.bytes.keysOf(SESSION, fileId)).toEqual([]);
    // A retry answers the same refusal (BR3.10).
    const again = await h.complete(fileId);
    expect(!again.ok && again.error.code).toBe(code);
  });

  it("refuses a PDF that would pass 60 pages, keeping the 55 already counted (S5)", async () => {
    const h = setUp();
    await h.stage();
    h.state.script = okRun(55);
    const first = await h.upload(syntheticFile("pdf", 2_000, 1));
    expect((await h.complete(first)).ok).toBe(true);
    h.state.script = okRun(10);
    const second = await h.upload(syntheticFile("pdf", 2_000, 2));
    const answer = await h.complete(second);
    expect(!answer.ok && answer.error).toMatchObject({ code: "LIMIT_PAGES", limit: 60 });
    expect(h.bytes.keysOf(SESSION, second)).toEqual([]);
    expect(await h.pagesOf(second)).toEqual([]);
    expect((await h.record(first))?.pageCount).toBe(55);
    expect(await h.pagesOf(first)).toHaveLength(55);
  });

  it("accepts exactly 60 pages (BR2.3)", async () => {
    const h = setUp();
    await h.stage();
    h.state.script = okRun(30);
    const a = await h.upload(syntheticFile("pdf", 2_000, 1));
    const b = await h.upload(syntheticFile("pdf", 2_000, 2));
    expect((await h.complete(a)).ok).toBe(true);
    expect((await h.complete(b)).ok).toBe(true);
  });

  it("locks an encrypted PDF, keeping the original for the password and dropping the chunks", async () => {
    const h = setUp();
    h.state.script = outcomeRun("encrypted");
    const fileId = await ready(h);
    const answer = await h.complete(fileId);
    expect(!answer.ok && answer.error.code).toBe("PASSWORD_REQUIRED");
    expect(await h.record(fileId)).toMatchObject({
      uploadState: "locked",
      passwordProtected: true,
    });
    expect(h.bytes.keysOf(SESSION, fileId).map((k) => k.split("/").slice(3).join("/"))).toEqual([
      "o",
    ]);
    const again = await h.complete(fileId);
    expect(!again.ok && again.error.code).toBe("PASSWORD_REQUIRED");
    expect(h.transport.opened).toBe(1);
  });

  it("refuses a sixth needed cut as FILE_DAMAGED with no key left", async () => {
    const h = setUp();
    const fileId = await ready(h);
    await h.store.withSessionLock(SESSION, {}, async (tx) => {
      await tx.updateFile(fileId, { splitAttempt: MAX_SPLIT_ATTEMPTS });
      return { ok: true, value: undefined };
    });
    const answer = await h.complete(fileId);
    expect(!answer.ok && answer.error.code).toBe("FILE_DAMAGED");
    expect(h.transport.opened).toBe(0);
    expect(h.bytes.keysOf(SESSION, fileId)).toEqual([]);
  });
});

describe("the checksum (BR3.4)", () => {
  it("sends the file back to 0 when the stored bytes do not match, and a resend completes", async () => {
    const h = setUp();
    await h.stage();
    const good = syntheticFile("pdf", 3_000, 1);
    const announced = await h.announce(good);
    if (!announced.ok) throw new Error("announce failed");
    const fileId = announced.value.fileId;
    await h.send(fileId, syntheticFile("pdf", 3_000, 2));
    const answer = await h.complete(fileId);
    expect(!answer.ok && answer.error.code).toBe("CHECKSUM_MISMATCH");
    expect(await h.record(fileId)).toMatchObject({ uploadState: "announced", receivedBytes: 0 });
    expect(h.bytes.keysOf(SESSION, fileId)).toEqual([]);
    await h.send(fileId, good);
    expect((await h.complete(fileId)).ok).toBe(true);
  });

  it("answers CHECKSUM_MISMATCH for a file not fully received", async () => {
    const h = setUp();
    await h.stage();
    const file = syntheticFile("pdf", 3_000);
    const announced = await h.announce(file);
    if (!announced.ok) throw new Error("announce failed");
    const answer = await h.complete(announced.value.fileId);
    expect(!answer.ok && answer.error.code).toBe("CHECKSUM_MISMATCH");
  });
});

describe("completion crash and failure points (reliability-design section 3)", () => {
  it("step 1: a lock not taken in time answers busy and changes nothing", async () => {
    const h = setUp({ lockTimeoutMs: 30 });
    const fileId = await ready(h);
    let release!: () => void;
    const holding = h.store.withSessionLock(SESSION, {}, async () => {
      await new Promise<void>((r) => {
        release = r;
      });
      return { ok: true, value: undefined };
    });
    const answer = await h.complete(fileId);
    expect(!answer.ok && answer.error).toMatchObject({
      code: "STORE_UNAVAILABLE",
      reason: "session lock busy",
    });
    release();
    await holding;
    expect((await h.record(fileId))?.uploadState).toBe("receiving");
    expect((await h.complete(fileId)).ok).toBe(true);
  });

  it("step 2: a store fault while joining answers STORE_UNAVAILABLE; the file stays receiving", async () => {
    const h = setUp();
    const fileId = await ready(h);
    h.bytes.failNext("joinChunks");
    const answer = await h.complete(fileId);
    expect(!answer.ok && answer.error.code).toBe("STORE_UNAVAILABLE");
    expect(await h.record(fileId)).toMatchObject({ uploadState: "receiving", splitAttempt: 0 });
    expect((await h.complete(fileId)).ok).toBe(true);
  });

  it("step 3: no permit within 10 s answers busy; the file is unchanged and the retry succeeds (R-01)", async () => {
    const h = setUp({ permitCount: 1 });
    const fileId = await ready(h);
    const other = await h.permits.acquire({
      sessionId: sessionOf("Q"),
      fileId: `fil_${"Q".repeat(22)}` as FileId,
    });
    const answer = await h.complete(fileId);
    expect(!answer.ok && answer.error.code).toBe("STORE_UNAVAILABLE");
    expect(await h.record(fileId)).toMatchObject({ uploadState: "receiving", splitAttempt: 0 });
    if (other.ok) await h.permits.release(other.value);
    expect((await h.complete(fileId)).ok).toBe(true);
  });

  it("step 4: a session whose deletion started is refused before any renderer runs", async () => {
    const h = setUp();
    const fileId = await ready(h);
    await h.store.withSessionLock(SESSION, {}, async (tx) => {
      await tx.markDeletionStarted(h.clock.now());
      return { ok: true, value: undefined };
    });
    const answer = await h.complete(fileId);
    expect(!answer.ok && answer.error.code).toBe("SESSION_INVALID");
    expect(h.transport.opened).toBe(0);
  });

  it("after step 4: a cut left splitting by a dead process gives the bounded wait, busy within 5.5 s", async () => {
    const h = setUp();
    const fileId = await ready(h);
    await h.store.withSessionLock(SESSION, {}, async (tx) => {
      await tx.updateFile(fileId, {
        uploadState: "splitting",
        splitAttempt: 1,
        splitStartedAt: h.clock.now(),
      });
      return { ok: true, value: undefined };
    });
    const start = h.clock.now();
    const answer = await h.complete(fileId);
    expect(!answer.ok && answer.error).toMatchObject({
      code: "STORE_UNAVAILABLE",
      reason: "cut under way",
    });
    expect(h.clock.now() - start).toBeLessThanOrEqual(5_500);
  });

  it("step 5: an unreachable renderer puts the file back without using an attempt (R-13)", async () => {
    const h = setUp();
    const good = okRun(1);
    h.state.script = (run, request) =>
      run === 1 ? { answer: [], end: "unreachable" } : good(run, request);
    const fileId = await ready(h);
    const answer = await h.complete(fileId);
    expect(!answer.ok && answer.error.code).toBe("STORE_UNAVAILABLE");
    expect(await h.record(fileId)).toMatchObject({
      uploadState: "receiving",
      splitAttempt: 0,
      cleanupPending: false,
    });
    expect((await h.complete(fileId)).ok).toBe(true);
    expect((await h.record(fileId))?.splitAttempt).toBe(1);
  });

  it("five unreachable renderers never use up the attempts, and the sixth try completes", async () => {
    const h = setUp();
    const good = okRun(1);
    h.state.script = (run, request) =>
      run <= 5 ? { answer: [], end: "unreachable" } : good(run, request);
    const fileId = await ready(h);
    for (let i = 0; i < 5; i += 1) expect((await h.complete(fileId)).ok).toBe(false);
    expect((await h.record(fileId))?.splitAttempt).toBe(0);
    expect((await h.complete(fileId)).ok).toBe(true);
  });

  it("step 6: a store fault while writing parts deletes that attempt's keys and lowers the number (R-13)", async () => {
    const h = setUp();
    h.state.script = okRun(3);
    const fileId = await ready(h);
    h.bytes.failNext("putStream");
    const answer = await h.complete(fileId);
    expect(!answer.ok && answer.error.code).toBe("STORE_UNAVAILABLE");
    expect(await h.record(fileId)).toMatchObject({ uploadState: "receiving", splitAttempt: 0 });
    expect(partKeys(h, fileId, 1)).toEqual([]);
    expect((await h.complete(fileId)).ok).toBe(true);
    expect(partKeys(h, fileId, 1)).toHaveLength(3);
  });

  it("R-04: when the attempt's keys cannot be deleted the file goes back with cleanupPending, attempt kept", async () => {
    const h = setUp();
    h.state.script = okRun(2);
    const fileId = await ready(h);
    h.bytes.failNext("putStream");
    // The client's own discard and the revert's delete both fail.
    h.bytes.failNext("deleteKeys", 2);
    const logs = captureLogs();
    const answer = await h.complete(fileId);
    logs.stop();
    expect(!answer.ok && answer.error.code).toBe("STORE_UNAVAILABLE");
    expect(await h.record(fileId)).toMatchObject({
      uploadState: "receiving",
      splitAttempt: 1,
      cleanupPending: true,
    });
    expect(logs.lines().find((l) => l.event === "document-intake.cut-reverted")).toMatchObject({
      revertReason: "store-error",
      count: 1,
    });
    // The next cut uses a fresh attempt's keys and completes.
    expect((await h.complete(fileId)).ok).toBe(true);
    expect((await h.record(fileId))?.splitAttempt).toBe(2);
  });

  it("step 7: a lost commit puts the file back and deletes the attempt's parts", async () => {
    const h = setUp({ lockTimeoutMs: 30 });
    h.state.script = okRun(2);
    const fileId = await ready(h);
    // Hold the session lock from the last part write until the revert starts deleting keys.
    let release!: () => void;
    let holding: Promise<unknown> | undefined;
    let writes = 0;
    h.bytes.before = (op) => {
      if (op === "putStream" && (writes += 1) === 2) {
        holding = h.store.withSessionLock(SESSION, {}, async () => {
          await new Promise<void>((r) => {
            release = r;
          });
          return { ok: true, value: undefined };
        });
      }
      if (op === "deleteKeys" && holding) release();
      return undefined;
    };
    const answer = await h.complete(fileId);
    await holding;
    h.bytes.before = undefined;
    expect(!answer.ok && answer.error.code).toBe("STORE_UNAVAILABLE");
    expect(await h.record(fileId)).toMatchObject({ uploadState: "receiving", splitAttempt: 0 });
    expect(await h.pagesOf(fileId)).toEqual([]);
    expect(partKeys(h, fileId, 1)).toEqual([]);
  });

  it("step 7: a deletion mark set during the cut means nothing is committed", async () => {
    const h = setUp();
    h.state.script = okRun(2);
    const fileId = await ready(h);
    const hold = holdCall(h, "putStream");
    const completing = h.complete(fileId);
    await hold.arrived;
    await h.store.withSessionLock(SESSION, {}, async (tx) => {
      await tx.markDeletionStarted(h.clock.now());
      return { ok: true, value: undefined };
    });
    hold.release();
    const answer = await completing;
    expect(!answer.ok && answer.error.code).toBe("SESSION_INVALID");
    expect(await h.pagesOf(fileId)).toEqual([]);
    expect(partKeys(h, fileId, 1)).toEqual([]);
  });

  it("step 8: a failed delete of the original after the commit still answers success", async () => {
    const h = setUp();
    const fileId = await ready(h);
    h.bytes.failNext("deleteKeys");
    const logs = captureLogs();
    expect((await h.complete(fileId)).ok).toBe(true);
    logs.stop();
    expect((await h.record(fileId))?.uploadState).toBe("complete");
    expect(logs.lines().find((l) => l.event === "document-intake.deletion")).toMatchObject({
      deletionKind: "release",
      intakeOutcome: "retried",
    });
  });

  it("R-03 order: a reset, a new attempt, then the old process's clean-up leaves the new parts", async () => {
    const h = setUp();
    h.state.script = okRun(2);
    const fileId = await ready(h);
    const hold = holdCall(h, "putStream");
    const old = h.complete(fileId);
    await hold.arrived;
    // The clean-up job resets the stuck cut (its condition: splitting at attempt 1).
    await h.store.withSessionLock(SESSION, {}, async (tx) => {
      await tx.updateFile(
        fileId,
        { uploadState: "receiving", splitStartedAt: undefined },
        { states: ["splitting"], splitAttempt: 1 },
      );
      await tx.deletePagesOf(fileId);
      return { ok: true, value: undefined };
    });
    // The old cut's permit lease has run out, so the family's retry may take one.
    h.clock.time += PERMIT_LEASE_MS + 1;
    h.bytes.before = undefined;
    expect((await h.complete(fileId)).ok).toBe(true);
    expect(partKeys(h, fileId, 2)).toHaveLength(2);
    hold.release();
    expect((await old).ok).toBe(true);
    expect(partKeys(h, fileId, 1)).toEqual([]);
    expect(partKeys(h, fileId, 2)).toHaveLength(2);
    expect(await h.record(fileId)).toMatchObject({ uploadState: "complete", splitAttempt: 2 });
    expect(await h.pagesOf(fileId)).toHaveLength(2);
  });

  it("a second completion while the first cuts waits and answers the first's outcome", async () => {
    const h = setUp();
    const fileId = await ready(h);
    const hold = holdCall(h, "putStream");
    const first = h.complete(fileId);
    await hold.arrived;
    const second = h.complete(fileId);
    await new Promise((r) => setImmediate(r));
    hold.release();
    expect((await first).ok).toBe(true);
    expect((await second).ok).toBe(true);
    expect(h.transport.opened).toBe(1);
  });
});

describe("completion lines (observability-design section 1)", () => {
  it("logs the completion with its burst label and outcome, and the render with its request ID", async () => {
    const h = setUp();
    const fileId = await ready(h);
    const logs = captureLogs();
    await h.complete(fileId);
    logs.stop();
    const lines = logs.lines();
    expect(lines.find((l) => l.event === "document-intake.completion")).toMatchObject({
      intakeOutcome: "ok",
      intakeBurst: "no",
    });
    const render = lines.find((l) => l.event === "document-intake.render");
    expect(render).toMatchObject({ rendererMode: "intake-cut", rendererOutcome: "ok", count: 1 });
    expect(String(render?.correlationId)).toMatch(/^req_/);
    expect(lines.find((l) => l.event === "document-intake.call")).toMatchObject({
      intakeOperation: "completeFile",
      intakeOutcome: "ok",
      intakeWaited: "no",
    });
    expect(lines.find((l) => l.event === "document-intake.permits")).toMatchObject({
      permitsHeld: 0,
    });
  });
});

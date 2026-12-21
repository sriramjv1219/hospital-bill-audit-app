// Business-logic tests for the per-session lock as the operations use it (code-generation
// Step 20; reliability-design section 4; NFR3.5, NFR14.6), and for the service boundary: schema
// checks, faults turned into INTERNAL, call lines and the log capture (BR1.2). Synthetic only.
import type { FileId, SessionId } from "@/contracts/types/ids";
import { captureLogs } from "../../contracts/harness/logCapture";
import { okRun, OTHER_SESSION, SESSION, setUp, syntheticFile, type Harness } from "./harness";

/** Holds the session's lock until the returned function is called. */
function holdLock(h: Harness, sessionId: SessionId = SESSION) {
  let release!: () => void;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  const held = h.store.withSessionLock(sessionId, {}, async () => {
    await gate;
    return { ok: true as const, value: undefined };
  });
  return async () => {
    release();
    await held;
  };
}

const BUSY = { code: "STORE_UNAVAILABLE", reason: "session lock busy" };

describe("the per-session lock (reliability-design section 4)", () => {
  const operations: [
    string,
    (h: Harness, fileId: FileId, file: Uint8Array) => Promise<{ ok: boolean }>,
  ][] = [
    ["setBillStage", (h) => h.stage(SESSION, "already-paid")],
    ["announceFile", (h) => h.announce(syntheticFile("pdf", 200, 9))],
    ["appendChunk", (h, fileId, file) => h.send(fileId, file)],
    ["completeFile", (h, fileId) => h.complete(fileId)],
    ["removeFile", (h, fileId) => h.service.removeFile({ sessionId: SESSION, fileId })],
  ];

  it.each(operations)(
    "%s answers busy when the lock is not taken in time, changing nothing",
    async (_n, run) => {
      const h = setUp({ lockTimeoutMs: 30 });
      await h.stage();
      const file = syntheticFile("pdf", 1_000);
      const a = await h.announce(file);
      if (!a.ok) throw new Error("announce failed");
      const before = await h.record(a.value.fileId);
      const release = holdLock(h);
      const answer = (await run(h, a.value.fileId, file)) as { ok: false; error: unknown };
      expect(answer.ok).toBe(false);
      expect(answer.error).toMatchObject(BUSY);
      await release();
      expect(await h.record(a.value.fileId)).toEqual(before);
    },
  );

  it.each(operations)("%s goes ahead once the holder lets go within the wait", async (_n, run) => {
    const h = setUp();
    await h.stage();
    h.state.script = okRun(1);
    const file = syntheticFile("pdf", 1_000);
    const a = await h.announce(file);
    if (!a.ok) throw new Error("announce failed");
    if (_n === "completeFile" || _n === "removeFile") await h.send(a.value.fileId, file);
    const release = holdLock(h);
    const running = run(h, a.value.fileId, file);
    await new Promise((r) => setTimeout(r, 10));
    await release();
    expect((await running).ok).toBe(true);
  });

  it("never holds up another session", async () => {
    const h = setUp({ lockTimeoutMs: 30 });
    await h.stage(OTHER_SESSION);
    const release = holdLock(h, SESSION);
    expect((await h.announce(syntheticFile("pdf", 200), { sessionId: OTHER_SESSION })).ok).toBe(
      true,
    );
    await release();
  });

  it("runs one session's chunks of different files one at a time without losing a raise", async () => {
    const h = setUp();
    await h.stage();
    const files = Array.from({ length: 6 }, (_, i) => syntheticFile("pdf", 900, i + 1));
    const ids: FileId[] = [];
    for (const f of files) {
      const a = await h.announce(f);
      if (a.ok) ids.push(a.value.fileId);
    }
    await Promise.all(ids.map((id, i) => h.send(id, files[i])));
    for (const [i, id] of ids.entries()) {
      expect((await h.record(id))?.receivedBytes).toBe(files[i].byteLength);
    }
  });

  it("is never held while the renderer runs: a chunk of another file lands during a cut", async () => {
    const h = setUp({ lockTimeoutMs: 30 });
    await h.stage();
    h.state.script = okRun(1);
    const first = await h.upload(syntheticFile("pdf", 900, 1));
    const otherFile = syntheticFile("pdf", 900, 2);
    const other = await h.announce(otherFile);
    if (!other.ok) throw new Error("announce failed");
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let reached!: () => void;
    const arrived = new Promise<void>((r) => {
      reached = r;
    });
    h.bytes.before = (op) => {
      if (op !== "putStream") return undefined;
      h.bytes.before = undefined;
      reached();
      return gate;
    };
    const cutting = h.complete(first);
    await arrived;
    expect((await h.send(other.value.fileId, otherFile)).ok).toBe(true);
    release();
    expect((await cutting).ok).toBe(true);
  });

  it("rolls a failed transaction back, so a fault leaves nothing half-written", async () => {
    const h = setUp();
    await h.stage();
    const answer = await h.store.withSessionLock(SESSION, {}, async (tx) => {
      await tx.setBillStage("already-paid", h.clock.now());
      throw new Error("synthetic fault");
    });
    expect(!answer.ok && answer.error.code).toBe("INTERNAL");
    const checklist = await h.service.checklist(SESSION);
    expect(checklist.ok && checklist.value.billStage).toBe("at-discharge");
  });

  it("is free again after an operation that failed", async () => {
    const h = setUp({ lockTimeoutMs: 30 });
    await h.stage();
    const refused = await h.announce(syntheticFile("pdf", 25_000_001));
    expect(refused.ok).toBe(false);
    expect((await h.announce(syntheticFile("pdf", 200))).ok).toBe(true);
  });
});

describe("the service boundary", () => {
  it.each([
    [
      "announceFile",
      (h: Harness) => h.service.announceFile({ sessionId: SESSION, fileName: "a.pdf" }),
    ],
    [
      "appendChunk",
      (h: Harness) =>
        h.service.appendChunk({
          sessionId: SESSION,
          fileId: "nope",
          offset: 0,
          bytes: new Uint8Array(1),
        }),
    ],
    ["completeFile", (h: Harness) => h.service.completeFile({ sessionId: "ses_bad" })],
    ["listFiles", (h: Harness) => h.service.listFiles("not-a-session" as SessionId)],
    ["deleteSessionData", (h: Harness) => h.service.deleteSessionData("x" as SessionId)],
  ])("refuses a bad %s input as VALIDATION_FAILED", async (_n, call) => {
    const answer = await call(setUp());
    expect(!answer.ok && answer.error.code).toBe("VALIDATION_FAILED");
  });

  it.each([
    "unlockPdf",
    "pagesToProcess",
    "pageImage",
    "recordReadResults",
    "skipReupload",
    "releaseOriginal",
  ] as const)("answers %s by its own rules now that Group 3 built it", async (name) => {
    const h = setUp();
    const inputs: Record<typeof name, unknown> = {
      unlockPdf: { sessionId: SESSION, fileId: `fil_${"F".repeat(22)}`, password: "x" },
      pagesToProcess: SESSION,
      pageImage: { sessionId: SESSION, pageId: `pag_${"P".repeat(22)}` },
      recordReadResults: { sessionId: SESSION, pageId: `pag_${"P".repeat(22)}`, readState: "read" },
      skipReupload: { sessionId: SESSION, pageId: `pag_${"P".repeat(22)}` },
      releaseOriginal: { sessionId: SESSION, fileId: `fil_${"F".repeat(22)}` },
    };
    const call = h.service[name].bind(h.service) as (
      input: unknown,
    ) => Promise<{ ok: boolean; value?: unknown; error?: { code: string } }>;
    const answer = await call(inputs[name]);
    // An empty session holds no file or page: NOT_FOUND, or no pages at all.
    if (name === "pagesToProcess") expect(answer).toEqual({ ok: true, value: [] });
    else expect(answer.error?.code).toBe("NOT_FOUND");
  });

  it("turns an unexpected fault into INTERNAL, logged without its message", async () => {
    const h = setUp();
    await h.stage();
    h.store.read = () => {
      throw new Error("SYNTHETIC-FAULT-TEXT");
    };
    const logs = captureLogs();
    const answer = await h.service.listFiles(SESSION);
    logs.stop();
    expect(!answer.ok && answer.error.code).toBe("INTERNAL");
    expect(logs.raw()).not.toContain("SYNTHETIC-FAULT-TEXT");
    expect(logs.lines().find((l) => l.event === "document-intake.call")).toMatchObject({
      intakeOperation: "listFiles",
      intakeOutcome: "internal",
    });
  });

  it("logs busy answers with their reason", async () => {
    const h = setUp({ lockTimeoutMs: 30 });
    await h.stage();
    const release = holdLock(h);
    const logs = captureLogs();
    await h.announce(syntheticFile("pdf", 200));
    logs.stop();
    await release();
    expect(logs.lines().find((l) => l.event === "document-intake.busy")).toMatchObject({
      intakeOperation: "announceFile",
      busyReason: "lock-wait",
    });
  });

  it("writes no file name, file byte, page text or ID of a session or file to any line (BR1.2)", async () => {
    const h = setUp();
    const marker = "SYNTHMARKERQX";
    const logs = captureLogs();
    await h.stage();
    h.state.script = okRun(2, `FINAL BILL ${marker}`);
    const body = syntheticFile("pdf", 3_000);
    body.set(new TextEncoder().encode(marker), 100);
    const fileId = await h.upload(body, { fileName: `${marker}.pdf` });
    await h.complete(fileId);
    await h.service.listFiles(SESSION);
    await h.service.removeFile({ sessionId: SESSION, fileId });
    await h.service.deleteSessionData(SESSION);
    logs.stop();
    const raw = logs.raw();
    expect(raw).toContain("document-intake.call");
    expect(raw).not.toContain(marker);
    expect(raw).not.toContain(SESSION);
    expect(raw).not.toContain(fileId);
    expect(raw).not.toMatch(/ses_|fil_|doc_|pag_/);
  });
});

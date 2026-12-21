// Store tests against the in-memory store (code-generation Step 10): the lock's one-at-a-time rule,
// conditional updates, session scoping and the pending-replacement rule. Synthetic values only.
import type { Result } from "@/contracts/types/errors";
import type { DocumentId, FileId, PageId, SessionId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import { newFileRecord, type IntakeFile } from "@/units/document-intake/model/records";
import { InMemoryIntakeStore } from "@/units/document-intake/store/inMemoryStore";
import { LOCK_BUSY_REASON, type IntakeTx } from "@/units/document-intake/store/store";

const S1 = `ses_${"A".repeat(22)}` as SessionId;
const S2 = `ses_${"B".repeat(22)}` as SessionId;
const fileId = (n: number) => `fil_${String(n).padStart(22, "0")}` as FileId;
const PAGE = `pag_${"P".repeat(22)}` as PageId;
const DOC = `doc_${"D".repeat(22)}` as DocumentId;

function record(session: SessionId, n: number, over: Partial<IntakeFile> = {}): IntakeFile {
  return {
    ...newFileRecord({
      fileId: fileId(n),
      sessionId: session,
      groupingKey: "g1",
      announceSeq: n,
      sizeBytes: 100,
      sha256: "a".repeat(64),
      chunkSize: 4_194_304,
      now: 1,
    }),
    ...over,
  };
}

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
};

async function insert(store: InMemoryIntakeStore, file: IntakeFile) {
  return store.withSessionLock(file.sessionId, { create: true }, async (tx) =>
    ok(await tx.insertFile(file)),
  );
}

describe("in-memory store: the session lock (NFR3.4, BR3.11)", () => {
  it("runs one session's calls one at a time, in arrival order", async () => {
    const store = new InMemoryIntakeStore();
    const order: string[] = [];
    const gate = deferred();
    const first = store.withSessionLock(S1, { create: true }, async () => {
      order.push("first-start");
      await gate.promise;
      order.push("first-end");
      return ok(1);
    });
    const second = store.withSessionLock(S1, {}, async () => {
      order.push("second");
      return ok(2);
    });
    await new Promise((r) => setImmediate(r));
    expect(order).toEqual(["first-start"]);
    gate.resolve();
    expect(await Promise.all([first, second])).toEqual([ok(1), ok(2)]);
    expect(order).toEqual(["first-start", "first-end", "second"]);
  });

  it("lets another session run while one session holds its lock", async () => {
    const store = new InMemoryIntakeStore();
    const gate = deferred();
    const held = store.withSessionLock(S1, { create: true }, async () => {
      await gate.promise;
      return ok("s1");
    });
    expect(await store.withSessionLock(S2, { create: true }, async () => ok("s2"))).toEqual(
      ok("s2"),
    );
    gate.resolve();
    expect(await held).toEqual(ok("s1"));
  });

  it("answers busy after the lock wait and still serves later callers once free", async () => {
    let wake!: () => void;
    const sleep = () =>
      new Promise<void>((r) => {
        wake = r;
      });
    const store = new InMemoryIntakeStore({ sleep });
    const gate = deferred();
    const held = store.withSessionLock(S1, { create: true }, async () => {
      await gate.promise;
      return ok("held");
    });
    const waiting = store.withSessionLock(S1, {}, async () => ok("never"));
    await new Promise((r) => setImmediate(r));
    wake();
    expect(await waiting).toEqual(fail("STORE_UNAVAILABLE", LOCK_BUSY_REASON));
    const later = store.withSessionLock(S1, {}, async () => ok("later"));
    gate.resolve();
    expect(await held).toEqual(ok("held"));
    expect(await later).toEqual(ok("later"));
  });

  it("serialises 21 parallel announcements so exactly one passes the 20th place", async () => {
    const store = new InMemoryIntakeStore();
    const announce = (n: number): Promise<Result<string>> =>
      store.withSessionLock(S1, { create: true }, async (tx) => {
        const counted = (await tx.files()).length;
        if (counted >= 20) return fail("LIMIT_FILES", "full", 20);
        await new Promise((r) => setImmediate(r));
        await tx.insertFile(record(S1, n, { announceSeq: await tx.takeAnnounceSeq() }));
        return ok("in");
      });
    const answers = await Promise.all(Array.from({ length: 21 }, (_, i) => announce(i + 1)));
    expect(answers.filter((a) => !a.ok)).toHaveLength(1);
    const files = await store.read(S1, async (r) => ok(await r.files()));
    expect(files.ok && files.value.map((f) => f.announceSeq)).toEqual(
      Array.from({ length: 20 }, (_, i) => i + 1),
    );
  });
});

describe("in-memory store: transactions", () => {
  it("rolls back every write of a failed call", async () => {
    const store = new InMemoryIntakeStore();
    await insert(store, record(S1, 1));
    const failed = await store.withSessionLock(S1, {}, async (tx) => {
      await tx.updateFile(fileId(1), { uploadState: "receiving", receivedBytes: 50 });
      await tx.insertFile(record(S1, 2));
      return fail("CHECKSUM_MISMATCH", "x");
    });
    expect(failed.ok).toBe(false);
    const files = await store.read(S1, async (r) => ok(await r.files()));
    expect(files.ok && files.value.map((f) => [f.fileId, f.uploadState, f.receivedBytes])).toEqual([
      [fileId(1), "announced", 0],
    ]);
  });

  it("turns a throw inside a call into INTERNAL and keeps nothing", async () => {
    const store = new InMemoryIntakeStore();
    const thrown = await store.withSessionLock(S1, { create: true }, async (tx) => {
      await tx.setBillStage("at-discharge", 5);
      throw new Error("boom");
    });
    expect(thrown.ok ? "ok" : thrown.error.code).toBe("INTERNAL");
    expect(store.sessionCount()).toBe(0);
  });

  it("hands out copies, so a caller cannot change stored records by accident", async () => {
    const store = new InMemoryIntakeStore();
    await insert(store, record(S1, 1));
    await store.read(S1, async (r) => {
      const f = await r.file(fileId(1));
      if (f) f.receivedBytes = 99;
      return ok(undefined);
    });
    const again = await store.read(S1, async (r) => ok(await r.file(fileId(1))));
    expect(again.ok && again.value?.receivedBytes).toBe(0);
  });
});

describe("in-memory store: conditional updates (reliability-design section 3)", () => {
  async function update(
    store: InMemoryIntakeStore,
    body: (tx: IntakeTx) => Promise<IntakeFile | undefined>,
  ) {
    const r = await store.withSessionLock(S1, {}, async (tx) => ok(await body(tx)));
    return r.ok ? r.value : undefined;
  }

  it("changes a file only in the named states", async () => {
    const store = new InMemoryIntakeStore();
    await insert(store, record(S1, 1));
    expect(
      await update(store, (tx) =>
        tx.updateFile(fileId(1), { uploadState: "splitting" }, { states: ["receiving"] }),
      ),
    ).toBeUndefined();
    const moved = await update(store, (tx) =>
      tx.updateFile(
        fileId(1),
        { uploadState: "receiving" },
        { states: ["announced", "receiving"] },
      ),
    );
    expect(moved?.uploadState).toBe("receiving");
  });

  it("changes a cut's file only at its own split attempt", async () => {
    const store = new InMemoryIntakeStore();
    await insert(
      store,
      record(S1, 1, { uploadState: "splitting", splitAttempt: 2, splitStartedAt: 1 }),
    );
    expect(
      await update(store, (tx) =>
        tx.updateFile(
          fileId(1),
          { uploadState: "complete" },
          { states: ["splitting"], splitAttempt: 1 },
        ),
      ),
    ).toBeUndefined();
    const done = await update(store, (tx) =>
      tx.updateFile(
        fileId(1),
        { uploadState: "complete", splitStartedAt: undefined, pageCount: 3 },
        { states: ["splitting"], splitAttempt: 2 },
      ),
    );
    expect(done).toMatchObject({ uploadState: "complete", pageCount: 3 });
    expect(done).not.toHaveProperty("splitStartedAt");
  });
});

describe("in-memory store: session scoping (security-design section 9)", () => {
  it("never shows or changes another session's file", async () => {
    const store = new InMemoryIntakeStore();
    await insert(store, record(S1, 1));
    const seen = await store.read(S2, async (r) => ok([await r.file(fileId(1)), await r.files()]));
    expect(seen).toEqual(ok([undefined, []]));
    const changed = await store.withSessionLock(S2, { create: true }, async (tx) =>
      ok(await tx.updateFile(fileId(1), { uploadState: "removed" })),
    );
    expect(changed).toEqual(ok(undefined));
    const still = await store.read(S1, async (r) => ok((await r.file(fileId(1)))?.uploadState));
    expect(still).toEqual(ok("announced"));
  });

  it("refuses a record carrying another session's ID", async () => {
    const store = new InMemoryIntakeStore();
    const wrong = await store.withSessionLock(S1, { create: true }, async (tx) =>
      ok(await tx.insertFile(record(S2, 1))),
    );
    expect(wrong.ok ? "ok" : wrong.error.code).toBe("INTERNAL");
  });

  it("deletes every record of one session and leaves others", async () => {
    const store = new InMemoryIntakeStore();
    await insert(store, record(S1, 1));
    await insert(store, record(S2, 2));
    await store.withSessionLock(S1, {}, async (tx) => {
      await tx.insertDocument({
        documentId: DOC,
        sessionId: S1,
        groupingKey: "g1",
        kind: "pdf",
        orderChanged: false,
      });
      await tx.insertPages([
        {
          pageId: PAGE,
          fileId: fileId(1),
          pageNumber: 1,
          readState: "waiting",
          reuploadRequested: false,
          reuploadSkipped: false,
        },
      ]);
      return ok(undefined);
    });
    await store.withSessionLock(S1, {}, async (tx) => {
      await tx.deleteSession();
      return ok(undefined);
    });
    expect(store.sessionCount()).toBe(1);
    const s2 = await store.read(S2, async (r) => ok((await r.files()).length));
    expect(s2).toEqual(ok(1));
  });
});

describe("in-memory store: pending replacements (NFR3.7)", () => {
  it("answers the pending replacement instead of a second one", async () => {
    const store = new InMemoryIntakeStore();
    const first = await insert(store, record(S1, 1, { replacesPageId: PAGE }));
    expect(first.ok && "inserted" in first.value).toBe(true);
    const second = await insert(store, record(S1, 2, { replacesPageId: PAGE }));
    expect(second).toEqual(ok({ pendingReplacement: fileId(1) }));
  });

  it("allows a new replacement once the first is applied, refused or removed", async () => {
    const store = new InMemoryIntakeStore();
    await insert(
      store,
      record(S1, 1, { replacesPageId: PAGE, uploadState: "refused", refusalCode: "FILE_DAMAGED" }),
    );
    const next = await insert(store, record(S1, 2, { replacesPageId: PAGE }));
    expect(next.ok && "inserted" in next.value).toBe(true);
    await store.withSessionLock(S1, {}, async (tx) =>
      ok(await tx.updateFile(fileId(2), { replacementApplied: true })),
    );
    const third = await insert(store, record(S1, 3, { replacesPageId: PAGE }));
    expect(third.ok && "inserted" in third.value).toBe(true);
  });
});

describe("in-memory store: checklist and sequence", () => {
  it("creates the checklist with the bill stage, keeps the first deletion time and counts announces", async () => {
    const store = new InMemoryIntakeStore();
    const r = await store.withSessionLock(S1, {}, async (tx) => {
      const c = await tx.setBillStage("still-in-hospital", 10);
      await tx.markDeletionStarted(20);
      await tx.markDeletionStarted(30);
      const seqs = [await tx.takeAnnounceSeq(), await tx.takeAnnounceSeq()];
      return ok({ c, seqs, after: await tx.checklist() });
    });
    expect(r.ok && r.value.c).toMatchObject({ billStage: "still-in-hospital", billStageSetAt: 10 });
    expect(r.ok && r.value.c.checklistId).toMatch(/^dcl_/);
    expect(r.ok && r.value.seqs).toEqual([1, 2]);
    expect(r.ok && r.value.after?.deletionStartedAt).toBe(20);
  });

  it("refuses a page of a file the session does not have", async () => {
    const store = new InMemoryIntakeStore();
    const r = await store.withSessionLock(S1, { create: true }, async (tx) => {
      await tx.insertPages([
        {
          pageId: PAGE,
          fileId: fileId(9),
          pageNumber: 1,
          readState: "waiting",
          reuploadRequested: false,
          reuploadSkipped: false,
        },
      ]);
      return ok(undefined);
    });
    expect(r.ok ? "ok" : r.error.code).toBe("INTERNAL");
  });
});

// Step 23: check-run storage (security-design.md section 5; BR16.2; contracts BR3.3, BR5.4, BR5.9).
// Run numbers increase, a write after the closed-session marker is refused, another session's run
// is NOT_FOUND, and a full deletion (W8) racing a run write never leaves a run behind.
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import type { CheckOutcomeRecord } from "@/units/bill-analysis/model/checks";
import type { StoredCheckRun } from "@/units/bill-analysis/store/billAnalysisStore";
import { BillModelRepository } from "@/units/bill-analysis/store/billModelRepository";
import {
  CheckRunRepository,
  sortedOutcomes,
  type CheckRunDraft,
} from "@/units/bill-analysis/store/checkRunRepository";
import { InMemoryBillAnalysisStore } from "@/units/bill-analysis/store/inMemoryStore";
import { SessionQueue } from "@/units/bill-analysis/store/sessionQueue";
import { minimalModel } from "./models";

const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "OK" : r.error!.code);

const result = (key: string) => ({
  resultKey: `CAL-01:${key.repeat(32)}`,
  kind: "finding" as const,
  suggestedClass: "likely-error" as const,
  confidence: "high" as const,
  whoToAsk: "ask-the-hospital" as const,
  lineRefs: [],
  documentRefs: [],
  affectedAmount: 100,
  facts: {},
});

function draft(sessionId: SessionId, outcomes?: CheckOutcomeRecord[]): CheckRunDraft {
  return {
    schemaVersion: 1,
    kind: "check-run",
    checkRunId: newId("CheckRunId"),
    sessionId,
    purpose: "full",
    ruleLibraryVersion: "fixture-1",
    referenceDataVersions: {},
    inputDigest: "a".repeat(64),
    startedAt: "2026-12-01T10:00:00Z",
    outcomes: outcomes ?? [
      { checkId: "chk_cal-02" as never, outcome: "no-finding", stateAtRun: "live", results: [] },
      {
        checkId: "chk_cal-01" as never,
        outcome: "finding",
        stateAtRun: "live",
        results: [result("b"), result("a")],
      },
    ],
  };
}

describe("CheckRunRepository", () => {
  let store: InMemoryBillAnalysisStore;
  let runs: CheckRunRepository;
  beforeEach(() => {
    store = new InMemoryBillAnalysisStore();
    runs = new CheckRunRepository(store);
  });

  it("numbers runs 1, 2, 3 and stores outcomes sorted by check ID, results by key", async () => {
    const sid = newId("SessionId");
    const first = await runs.record(sid, draft(sid));
    expect(first.ok && first.value.runNumber).toBe(1);
    expect(first.ok && first.value.outcomes.map((o) => o.checkId)).toEqual([
      "chk_cal-01",
      "chk_cal-02",
    ]);
    expect(first.ok && first.value.outcomes[0].results.map((r) => r.resultKey[7])).toEqual([
      "a",
      "b",
    ]);
    await runs.record(sid, draft(sid));
    await runs.record(sid, draft(sid));
    const all = await runs.list(sid);
    expect(all.ok && all.value.map((r) => r.runNumber)).toEqual([1, 2, 3]);
    expect(code(await runs.get(sid, 2))).toBe("OK");
  });

  it("gives two runs started together different numbers (one queue per session)", async () => {
    const sid = newId("SessionId");
    const both = await Promise.all([runs.record(sid, draft(sid)), runs.record(sid, draft(sid))]);
    expect(both.map((r) => r.ok && r.value.runNumber).sort()).toEqual([1, 2]);
  });

  it("follows a skeleton run's number and leaves earlier skeleton runs out of the list", async () => {
    const sid = newId("SessionId");
    await store.putCheckRun(sid, { schemaVersion: 0, runNumber: 1 });
    const run = await runs.record(sid, draft(sid));
    expect(run.ok && run.value.runNumber).toBe(2);
    const all = await runs.list(sid);
    expect(all.ok && all.value.map((r) => r.runNumber)).toEqual([2]);
  });

  it("refuses a run write after the closed-session marker (SESSION_INVALID)", async () => {
    const sid = newId("SessionId");
    await store.closeSession(sid);
    expect(code(await runs.record(sid, draft(sid)))).toBe("SESSION_INVALID");
    expect(store.countFor(sid)).toBe(0);
  });

  it("answers NOT_FOUND for another session's run, as for a missing run (contracts BR3.3)", async () => {
    const owner = newId("SessionId");
    await runs.record(owner, draft(owner));
    const other = newId("SessionId");
    expect(code(await runs.get(other, 1))).toBe("NOT_FOUND");
    expect(code(await runs.get(owner, 9))).toBe("NOT_FOUND");
    const listed = await runs.list(other);
    expect(listed.ok && listed.value).toEqual([]);
    // A run stored under one session but naming another is never handed out.
    const stranger = newId("SessionId");
    const foreign = draft(owner);
    await store.putCheckRun(stranger, {
      ...foreign,
      outcomes: sortedOutcomes(foreign.outcomes),
      runNumber: 1,
    } as StoredCheckRun);
    expect(code(await runs.get(stranger, 1))).toBe("NOT_FOUND");
  });

  it("refuses a run of another session and a run that does not match its shape", async () => {
    const sid = newId("SessionId");
    expect(code(await runs.record(sid, draft(newId("SessionId"))))).toBe("INTERNAL");
    const bad = draft(sid, [
      { checkId: "chk_cal-01" as never, outcome: "finding", stateAtRun: "live", results: [] },
    ]);
    expect(code(await runs.record(sid, bad))).toBe("INTERNAL");
    expect(store.countFor(sid)).toBe(0);
    await store.putCheckRun(sid, { schemaVersion: 1, runNumber: 1, outcomes: "x" });
    expect(code(await runs.get(sid, 1))).toBe("INTERNAL");
    expect(code(await runs.list(sid))).toBe("INTERNAL");
  });

  it("sorts outcomes and results by code point, never by locale", () => {
    const sorted = sortedOutcomes(draft(newId("SessionId")).outcomes);
    expect(sorted.map((o) => o.checkId)).toEqual(["chk_cal-01", "chk_cal-02"]);
  });
});

describe("full deletion (W8; BR16.2)", () => {
  it("removes readings, the bill model and every run, and is idempotent", async () => {
    const store = new InMemoryBillAnalysisStore();
    const queue = new SessionQueue();
    const runs = new CheckRunRepository(store, queue);
    const models = new BillModelRepository(store, queue);
    const sid = newId("SessionId");
    expect(code(await models.save(sid, minimalModel(sid)))).toBe("OK");
    await runs.record(sid, draft(sid));
    await runs.record(sid, draft(sid));
    expect(store.countFor(sid)).toBe(3);
    expect(await queue.run(sid, () => store.closeSession(sid))).toEqual({
      ok: true,
      value: { deleted: true },
    });
    expect(store.countFor(sid)).toBe(0);
    expect(await store.closeSession(sid)).toEqual({ ok: true, value: { deleted: true } });
    expect(code(await runs.record(sid, draft(sid)))).toBe("SESSION_INVALID");
  });

  /**
   * A store whose writes take time between the marker check and the landing write, and whose
   * deletion takes time between the marker and the sweep, as a remote store's calls do. Without
   * the shared session queue, a deletion could sweep while a run write was still landing.
   */
  class SlowStore extends InMemoryBillAnalysisStore {
    constructor(
      private readonly delay: () => Promise<void>,
      private readonly closeDelay: () => Promise<void> = delay,
    ) {
      super();
    }
    async putCheckRun(sessionId: SessionId, run: StoredCheckRun): Promise<Result<void>> {
      const closed = await this.isClosed(sessionId);
      if (!closed.ok || closed.value)
        return fail("SESSION_INVALID", "session deletion has started");
      await this.delay();
      // The write lands after the wait, as a slow remote write would; it was accepted before.
      return this.land(sessionId, run);
    }
    private async land(sessionId: SessionId, run: StoredCheckRun) {
      (this as unknown as { runs: { put: (s: string, k: string, v: unknown) => void } }).runs.put(
        sessionId,
        `run-${run.runNumber}`,
        structuredClone(run),
      );
      return okVoid();
    }
    async closeSession(sessionId: SessionId) {
      await this.closeDelay();
      return super.closeSession(sessionId);
    }
  }

  it("never leaves a run behind when a deletion races a run write, over many tries", async () => {
    let seed = 7;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed / 2_147_483_648;
    };
    const delay = () =>
      new Promise<void>((resolve) => setTimeout(resolve, Math.floor(random() * 3)));
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const store = new SlowStore(delay);
      const queue = new SessionQueue();
      const runs = new CheckRunRepository(store, queue);
      const sid = newId("SessionId");
      const writing = runs.record(sid, draft(sid));
      if (random() < 0.5) await delay();
      const deleting = queue.run(sid, () => store.closeSession(sid));
      const [written, deleted] = await Promise.all([writing, deleting]);
      expect(deleted.ok).toBe(true);
      expect(["OK", "SESSION_INVALID"]).toContain(code(written));
      expect(store.countFor(sid)).toBe(0);
      expect(queue.pending).toBe(0);
    }
  });

  it("would leave a run behind without the queue (the race the queue prevents)", async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const store = new SlowStore(
      () => gate,
      async () => undefined,
    );
    const runs = new CheckRunRepository(store); // its own queue: deletion does not wait for it
    const sid = newId("SessionId");
    const writing = runs.record(sid, draft(sid));
    await new Promise((r) => setTimeout(r, 0)); // the write has passed its marker check
    await store.closeSession(sid); // marker, sweep (nothing yet), confirm
    release();
    await writing;
    expect(store.countFor(sid)).toBe(1);
  });

  it("runs a failed or faulting change and still runs the next one", async () => {
    const queue = new SessionQueue();
    const sid = newId("SessionId");
    const failing = queue.run(sid, async () => {
      throw new Error("planted fault");
    });
    const next = queue.run(sid, async () => ok(1));
    await expect(failing).rejects.toThrow("planted fault");
    expect(await next).toEqual({ ok: true, value: 1 });
  });
});

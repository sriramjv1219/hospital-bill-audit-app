// Step 38: two-process and store-level reliability (reliability-design sections 3, 4, 10 and 13;
// NFR3.5, NFR3.6, NFR3.8 to NFR3.10, NFR3.13, NFR14.4; NFR Design R-01, R-02, R-14 to R-16; S25).
// The app side and the workers are separate Node processes on the throwaway PostgreSQL, with stub
// owners, case-processing and feedback-insights answered by this process. It runs in the database
// job at the 1/10 time scale (claim 12 s, sweep budget 5.5 s, owner attempt 1 s, end-route deadline
// 1 s) and nightly at scale 1. Synthetic sessions only.
import type { SessionId } from "@/contracts/types/ids";
import { describeDb } from "./spDbHarness";
import {
  createProcessHarness,
  scaled,
  waitFor,
  type ProcessHarness,
  type SpProcess,
} from "./processHarness";
import type { ReportSummary } from "./spChild";

type EndAnswer = {
  ok: boolean;
  value?: { deletionConfirmed: boolean; isNew?: boolean; previousDeleted?: boolean };
};

const S = scaled(10_000) / 10; // one design second at this scale
/** The slack a request gets on top of its own wait, for the IPC hops and the store's round trips. */
const SLACK_MS = 600;

jest.setTimeout(Math.max(240_000, scaled(2_400_000)));

/** Times a command. */
async function timed<T>(work: Promise<T>): Promise<{ value: T; ms: number }> {
  const started = Date.now();
  const value = await work;
  return { value, ms: Date.now() - started };
}

const sweep = (w: SpProcess) => w.command<{ ok: boolean; value?: { processed: number } }>("sweep");

const alertsOf = (p: SpProcess, name: string) => p.events(name).length;

describeDb("two processes on one session store (Step 38)", () => {
  let h: ProcessHarness;
  let app: SpProcess;

  beforeAll(async () => {
    h = await createProcessHarness();
    app = await h.app();
  });
  afterEach(() => {
    h.world.reset();
  });
  afterAll(async () => {
    await h?.close();
  });

  async function endingSession(storage = false): Promise<SessionId> {
    const sessionId = await app.command<SessionId>("ready");
    if (storage) {
      const kept = await app.command<{ ok: boolean }>("storageYes", sessionId);
      if (!kept.ok) throw new Error("storage consent");
    }
    await app.command("idleEnd", sessionId);
    return sessionId;
  }

  it("a sweep slot holds the claim with a slow owner attempt: a Discard, a retried I'm done and a Start a new check each answer truthfully, and only the holder calls the owner", async () => {
    const w1 = await h.worker("w1");
    const sessionId = await endingSession();
    h.world.hang.add("delete:findings-report");
    let requests:
      | Promise<
          [
            { value: EndAnswer; ms: number },
            { value: EndAnswer; ms: number },
            { value: EndAnswer; ms: number },
          ]
        >
      | undefined;
    h.world.onCall = (call) => {
      if (call.name !== "delete:findings-report" || call.process !== "w1" || requests) return;
      requests = Promise.all([
        timed(app.command<EndAnswer>("discard", sessionId)),
        timed(app.command<EndAnswer>("finish", sessionId)),
        timed(app.command<EndAnswer>("replace", sessionId)),
      ]);
    };
    const run = sweep(w1);
    await waitFor("the holder's owner attempt", () => requests !== undefined, 20 * S);
    const [discard, finish, replace] = await requests!;
    expect(discard.value).toMatchObject({ ok: true, value: { deletionConfirmed: false } });
    expect(discard.ms).toBeLessThan(scaled(10_000) + SLACK_MS);
    expect(finish.value).toMatchObject({ ok: true, value: { deletionConfirmed: false } });
    expect(finish.ms).toBeLessThan(scaled(10_000) + SLACK_MS);
    expect(replace.value).toMatchObject({
      ok: true,
      value: { isNew: true, previousDeleted: false },
    });
    expect(replace.ms).toBeLessThan(scaled(10_000) + SLACK_MS);
    await run;
    // No request made an attempt: only the holder called the owners and the cancel.
    for (const name of ["cancel", "delete:findings-report", "delete:bill-analysis"] as const) {
      expect(h.world.callsOf(name, sessionId, "app")).toEqual([]);
    }
    expect(alertsOf(app, "alert.session-privacy.deletion-pending")).toBeGreaterThanOrEqual(3);
    h.world.hang.clear();
    await sweep(w1);
    expect((await h.row(sessionId)).state).toBe("ENDED");
    await w1.kill();
  });

  it("the discard reason is carried by the holder: a Discard during its record attempt sets the override, closes feedback-insights at once, and no record is kept (BR7.1, S19)", async () => {
    const w1 = await h.worker("w1-reason");
    const sessionId = await endingSession(true);
    const recordHeld = h.world.pause("storeConsentedRecord", (c) => c.sessionId === sessionId);
    const run = sweep(w1);
    await recordHeld.reached;
    const discard = await app.command<EndAnswer>("discard", sessionId);
    expect(discard).toMatchObject({ ok: true, value: { deletionConfirmed: false } });
    expect(await h.row(sessionId)).toMatchObject({
      state: "ENDING",
      reason: "discarded",
      discardRequested: true,
    });
    // The one owner call a non-holder makes (R-02): feedback-insights, so its marker refuses the write.
    expect(h.world.callsOf("delete:feedback-insights", sessionId, "app")).toHaveLength(1);
    recordHeld.release();
    await run;
    await waitFor(
      "the ending to finish",
      async () => {
        await sweep(w1);
        return (await h.row(sessionId)).state === "ENDED";
      },
      30 * S,
      0,
    );
    expect(h.world.records.get(sessionId) ?? 0).toBe(0);
    for (const name of ["cancel", "delete:findings-report", "delete:bill-analysis"] as const) {
      expect(h.world.callsOf(name, sessionId, "app")).toEqual([]);
    }
    const ended = w1.events("session.ended").at(-1);
    expect(ended).toMatchObject({ reason: "discarded" });
    await w1.kill();
  });

  it("R-15: the holder finishing during the wait, and between the resolve and the override write, each answers deleted with no alert", async () => {
    const w1 = await h.worker("w1-r15");
    const before = alertsOf(app, "alert.session-privacy.deletion-pending");
    // During the wait.
    const first = await endingSession();
    h.world.delayMs["delete:findings-report"] = scaled(3_000);
    let discard: Promise<EndAnswer> | undefined;
    h.world.onCall = (call) => {
      if (call.name === "delete:findings-report" && call.sessionId === first && !discard) {
        discard = app.command<EndAnswer>("discard", first);
      }
    };
    await sweep(w1);
    await waitFor("the discard", () => discard !== undefined, 10 * S);
    expect(await discard!).toEqual({
      ok: true,
      value: { deletionStarted: true, deletionConfirmed: true },
    });
    expect((await h.row(first)).state).toBe("ENDED");
    // Between the request's resolve and its override write.
    h.world.reset();
    const second = await endingSession();
    const held = h.world.pause("afterResolve", (c) => c.sessionId === second);
    const answer = app.command<{ resolved: boolean; ended: EndAnswer }>(
      "discardAfterResolve",
      second,
    );
    await held.reached;
    await sweep(w1);
    expect((await h.row(second)).state).toBe("ENDED");
    held.release();
    expect(await answer).toEqual({
      resolved: true,
      ended: { ok: true, value: { deletionStarted: true, deletionConfirmed: true } },
    });
    expect(alertsOf(app, "alert.session-privacy.deletion-pending")).toBe(before);
    await w1.kill();
  });

  it("R-16: a Discard takes a backing-off session nobody holds; after a failed cancel and after the 6th owner attempt the next run takes the session", async () => {
    const w1 = await h.worker("w1-r16");
    // A Discard on a session waiting an hour for its next attempt.
    const waiting = await endingSession();
    await h.admin.query(
      "UPDATE session_privacy.session SET next_attempt_at = now() + interval '1 hour' WHERE session_id = $1",
      [waiting],
    );
    await sweep(w1);
    expect(h.world.callsOf("cancel", waiting)).toEqual([]);
    expect(await app.command<EndAnswer>("discard", waiting)).toMatchObject({
      ok: true,
      value: { deletionConfirmed: true },
    });
    expect(h.world.callsOf("cancel", waiting, "app")).toHaveLength(1);
    // After a failed cancel: the next run takes it.
    const cancelOnce = await endingSession();
    h.world.failWhen = (name, id) =>
      name === "cancel" && id === cancelOnce && h.world.callsOf("cancel", cancelOnce).length === 1
        ? "STORE_UNAVAILABLE"
        : undefined;
    await sweep(w1);
    expect((await h.row(cancelOnce)).cancelAttempts).toBe(1);
    await sweep(w1);
    expect(h.world.callsOf("cancel", cancelOnce, "w1-r16")).toHaveLength(2);
    expect((await h.row(cancelOnce)).state).toBe("ENDED");
    // After the 6th owner attempt: next_attempt_at is 60 s (scaled) on, inside the due tolerance.
    const stuck = await endingSession();
    h.world.failWhen = (name, id) =>
      name === "delete:findings-report" && id === stuck ? "STORE_UNAVAILABLE" : undefined;
    await waitFor(
      "six owner attempts",
      async () => {
        await sweep(w1);
        return (await h.ownerAttempts(stuck, "findings-report")) >= 6;
      },
      60 * S,
      0,
    );
    const row = await h.row(stuck);
    expect(row.nextAttemptAt! - Date.now()).toBeGreaterThan(scaled(30_000));
    const attempts = await h.ownerAttempts(stuck, "findings-report");
    await sweep(w1);
    expect(await h.ownerAttempts(stuck, "findings-report")).toBe(attempts);
    await new Promise((r) =>
      setTimeout(r, Math.max(0, row.nextAttemptAt! - Date.now() - scaled(4_000))),
    );
    await sweep(w1);
    expect(await h.ownerAttempts(stuck, "findings-report")).toBe(attempts + 1);
    expect(alertsOf(w1, "alert.owner-delete-failed")).toBe(1);
    await w1.kill();
  });

  it("S25: processes killed after the ENDING write, after the cancel, after counting a record attempt and during an owner attempt; the endings continue from their progress with at most one record", async () => {
    // 1. After the ENDING write: the app's Discard holds the claim and dies at its cancel.
    const appK = await h.app("app-k");
    const afterEnding = await appK.command<SessionId>("ready");
    const cancelHeld = h.world.pause("cancel", (c) => c.sessionId === afterEnding);
    void appK.command("discard", afterEnding).catch(() => undefined);
    await cancelHeld.reached;
    await appK.kill();
    cancelHeld.release();
    // 2. After the cancel: worker A dies as the cancel's answer reaches it.
    const afterCancel = await endingSession();
    const wA = await h.worker("wA");
    h.world.afterSend = (child, call) => {
      if (child === wA && call.name === "cancel" && call.sessionId === afterCancel) {
        void wA.kill();
      }
    };
    await sweep(wA).catch(() => undefined);
    await wA.exited;
    h.world.afterSend = undefined;
    // 3. After counting the 2nd record attempt, before the call is made (S25).
    const afterCount = await endingSession(true);
    h.world.failing.set("storeConsentedRecord", ["STORE_FAILED"]);
    const wB = await h.worker("wB");
    const second = h.world.pause(
      "storeConsentedRecord",
      (c) =>
        c.sessionId === afterCount &&
        h.world.callsOf("storeConsentedRecord", afterCount).length === 2,
    );
    const runB = sweep(wB).catch(() => undefined);
    await second.reached;
    expect((await h.row(afterCount)).recordAttempts).toBe(2);
    await wB.kill();
    second.release();
    await runB;
    // 4. During an owner attempt, the other owners having confirmed.
    const duringOwner = await endingSession();
    const wC = await h.worker("wC");
    const ownerHeld = h.world.pause("delete:findings-report", (c) => c.sessionId === duringOwner);
    const runC = sweep(wC).catch(() => undefined);
    await ownerHeld.reached;
    await waitFor(
      "the other owners to confirm",
      async () => ((await h.row(duringOwner)).ownersConfirmed ?? []).length === 4,
      10 * S,
    );
    await wC.kill();
    ownerHeld.release();
    await runC;
    for (const id of [afterEnding, afterCancel, afterCount, duringOwner]) {
      expect((await h.row(id)).state).toBe("ENDING");
    }
    // The claims expire (2 minutes, scaled) and a new worker continues every one.
    const wD = await h.worker("wD");
    await waitFor(
      "the claims to expire and the endings to finish",
      async () => {
        await sweep(wD);
        const rows = await Promise.all(
          [afterEnding, afterCancel, afterCount, duringOwner].map((id) => h.row(id)),
        );
        return rows.every((r) => r.state === "ENDED");
      },
      scaled(300_000),
      scaled(5_000),
    );
    // Nothing done was done again, and no owner was asked before the job was cancelled.
    expect(h.world.callsOf("delete:bill-analysis", duringOwner)).toHaveLength(1);
    expect(h.world.callsOf("cancel", duringOwner)).toHaveLength(1);
    for (const id of [afterEnding, afterCancel]) {
      const cancelled = h.world.callsOf("cancel", id).filter((c) => c.succeeded && c.answered);
      const firstDelete = Math.min(
        ...h.world.calls
          .filter((c) => c.sessionId === id && c.name.startsWith("delete:"))
          .map((c) => c.at),
      );
      expect(cancelled.length).toBeGreaterThanOrEqual(1);
      expect(Math.min(...cancelled.map((c) => c.endedAt!))).toBeLessThanOrEqual(firstDelete);
    }
    // S25: the 2nd attempt was counted and never made; the next run made the 3rd, which stored.
    expect(h.world.records.get(afterCount)).toBe(1);
    expect(
      h.world.callsOf("storeConsentedRecord", afterCount).filter((c) => c.answered),
    ).toHaveLength(2);
    await wD.kill();
  });

  it("one visit per run with a failing cancel and a failing owner, and two runners racing never work one session together", async () => {
    const w1 = await h.worker("w1-visit");
    const cancelFails = await endingSession();
    const ownerFails = await endingSession();
    h.world.failWhen = (name, id) =>
      (name === "cancel" && id === cancelFails) ||
      (name === "delete:bill-analysis" && id === ownerFails)
        ? "STORE_UNAVAILABLE"
        : undefined;
    await sweep(w1);
    const report = w1.reports.at(-1)!;
    expect(report.worked.filter((id) => id === cancelFails)).toHaveLength(1);
    expect(report.worked.filter((id) => id === ownerFails)).toHaveLength(1);
    expect(h.world.callsOf("cancel", cancelFails)).toHaveLength(1);
    // Clean up these two before the race.
    h.world.failWhen = undefined;
    await waitFor(
      "the two to end",
      async () => {
        await sweep(w1);
        return (
          (await h.row(cancelFails)).state === "ENDED" &&
          (await h.row(ownerFails)).state === "ENDED"
        );
      },
      30 * S,
      0,
    );
    // The race: two workers sweep at the same moment over the same sessions.
    const w2 = await h.worker("w2-visit");
    const sessions: SessionId[] = [];
    for (let i = 0; i < 6; i += 1) sessions.push(await endingSession());
    h.world.delayMs["delete:findings-report"] = scaled(1_000);
    await Promise.all([sweep(w1), sweep(w2)]);
    const r1 = new Set(w1.reports.at(-1)!.worked);
    const r2 = new Set(w2.reports.at(-1)!.worked);
    for (const id of sessions) {
      expect((await h.row(id)).state).toBe("ENDED");
      expect(r1.has(id) !== r2.has(id)).toBe(true);
      const owners = h.world.calls.filter(
        (c) => c.sessionId === id && c.name.startsWith("delete:"),
      );
      expect(new Set(owners.map((c) => c.process)).size).toBe(1);
      expect(owners).toHaveLength(5);
    }
    // Fencing: a runner whose claim was taken over stops at its next write.
    h.world.reset();
    const fenced = await endingSession();
    const held = h.world.pause("delete:findings-report", (c) => c.sessionId === fenced);
    const run = sweep(w1);
    await held.reached;
    await h.admin.query(
      `UPDATE session_privacy.session SET ending_claim_token = ending_claim_token + 1,
         ending_claim_until = now() + interval '1 minute' WHERE session_id = $1`,
      [fenced],
    );
    const releasedAt = Date.now();
    held.release();
    await run;
    // The fenced runner made no attempt after it lost the claim, and did not delete the row.
    expect((await h.row(fenced)).state).toBe("ENDING");
    const late = h.world.calls.filter(
      (c) => c.sessionId === fenced && c.process === "w1-visit" && c.at > releasedAt,
    );
    expect(late).toEqual([]);
    await h.admin.query(
      "UPDATE session_privacy.session SET ending_claim_until = now() - interval '1 second' WHERE session_id = $1",
      [fenced],
    );
    await sweep(w2);
    expect((await h.row(fenced)).state).toBe("ENDED");
    await w1.kill();
    await w2.kill();
  });

  it("the worker's stop signal during a run: nothing new started, attempts recorded, claims released", async () => {
    const w1 = await h.worker("w1-stop");
    const sessions: SessionId[] = [];
    for (let i = 0; i < 3; i += 1) sessions.push(await endingSession());
    h.world.hang.add("delete:findings-report");
    void sweep(w1).catch(() => undefined);
    await waitFor(
      "three owner attempts in flight",
      () => sessions.every((id) => h.world.callsOf("delete:findings-report", id).length === 1),
      10 * S,
    );
    const stoppedAt = Date.now();
    expect(await w1.stop()).toBe(0);
    expect(w1.drained).toBe(true);
    const started = h.world.calls.filter((c) => c.process === "w1-stop" && c.at > stoppedAt);
    expect(started).toEqual([]);
    for (const id of sessions) {
      const row = await h.row(id);
      expect(row).toMatchObject({ state: "ENDING", claimHeld: false });
      expect(await h.ownerAttempts(id, "findings-report")).toBe(1);
    }
    // Clean up for the next test.
    h.world.hang.clear();
    const w2 = await h.worker("w2-stop");
    await sweep(w2);
    await w2.kill();
  });

  it("two workers: the sweep runs once per interval under the run lock, never two runs at once (NFR14.4)", async () => {
    const a = await h.worker("lock-a", { runLock: true });
    const b = await h.worker("lock-b", { runLock: true });
    for (let i = 0; i < 3; i += 1) await endingSession();
    await Promise.all([a.command("startScheduler"), b.command("startScheduler")]);
    const interval = scaled(60_000);
    await new Promise((r) => setTimeout(r, Math.round(interval * 2.6)));
    await Promise.all([a.stop(), b.stop()]);
    const runs: ReportSummary[] = [...a.reports, ...b.reports].sort(
      (x, y) => x.startedAt - y.startedAt,
    );
    expect(runs.length).toBeGreaterThanOrEqual(2);
    expect(runs.length).toBeLessThanOrEqual(3);
    for (let i = 1; i < runs.length; i += 1) {
      const previous = runs[i - 1]!;
      expect(runs[i]!.startedAt).toBeGreaterThanOrEqual(previous.startedAt + previous.durationMs);
      expect(runs[i]!.startedAt - previous.startedAt).toBeGreaterThanOrEqual(
        interval - scaled(5_000),
      );
    }
    const worked = runs.flatMap((r) => r.worked);
    expect(new Set(worked).size).toBe(worked.length);
  });
});

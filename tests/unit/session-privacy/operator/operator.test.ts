// Step 36: the operator commands stuck-endings and continue-endings (W14 step 4; BR6.6, BR6.8;
// NFR3.9, NFR7.10, NFR10.1; NFR Design R-01, R-16; Infrastructure Design R-09), on the in-memory
// store with Jest's fake clock and stub owners. Synthetic sessions only. Every test captures the
// logs and checks that no session ID reaches them.
import type { SessionId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import type { SessionStore } from "@/units/session-privacy/store/store";
import { continueEndings } from "../../../../scripts/session-privacy/continue-endings";
import {
  forgetSessionCredentials,
  readOperatorConfig,
  type OperatorStreams,
} from "../../../../scripts/session-privacy/operator";
import { LISTING_LIMIT, stuckEndings } from "../../../../scripts/session-privacy/stuck-endings";
import { harness, settle, type Harness } from "../service/harness";

const S = 1_000;
const MIN = 60 * S;
const HOUR = 60 * MIN;

function streams() {
  const out: string[] = [];
  const err: string[] = [];
  const s: OperatorStreams = { out: (t) => out.push(t), err: (t) => err.push(t) };
  return { s, out: () => out.join(""), err: () => err.join("") };
}

async function endingAt(h: Harness, reason: "idle" | "discarded" = "idle") {
  const sessionId = await h.start();
  const marked = await h.memory.markEnding(sessionId, { reason, now: Date.now() });
  if (!marked.ok || marked.value.kind !== "marked") throw new Error("markEnding");
  return sessionId;
}

async function stateOf(h: Harness, sessionId: SessionId) {
  const read = await h.memory.readSession(sessionId);
  if (!read.ok) throw new Error(read.error.code);
  return read.value?.session.state ?? "ENDED";
}

describe("stuck-endings (R-09)", () => {
  let h: Harness;
  afterEach(() => h?.stop());

  const deps = (isTTY: boolean, io: ReturnType<typeof streams>, store?: SessionStore) => ({
    store: store ?? h.memory,
    now: () => Date.now(),
    streams: io.s,
    isTTY,
  });

  it("lists the sessions ENDING for an hour or more on a terminal, with reason, unconfirmed owners and attempts", async () => {
    h = harness();
    const oldest = await endingAt(h, "discarded");
    h.jump(10 * MIN);
    const older = await endingAt(h);
    await h.memory.confirmOwner(older, "bill-analysis");
    h.jump(HOUR);
    await endingAt(h); // not yet an hour
    const io = streams();
    expect(await stuckEndings([], deps(true, io))).toBe(0);
    const lines = io.out().trim().split("\n");
    expect(lines[0]).toBe("2 session(s) ENDING for 1 hour or more");
    expect(lines[1]!.split("\t").slice(0, 3)).toEqual([
      oldest,
      new Date(Date.now() - HOUR - 10 * MIN).toISOString(),
      "discarded",
    ]);
    expect(lines[2]).toContain(older);
    expect(lines[2]).toMatch(
      /unconfirmed=document-intake,case-processing,findings-report,feedback-insights/,
    );
    expect(lines[2]).toContain("cancel=0");
    expect(lines[2]).toContain("record=pending:0");
    expect(io.err()).toBe("");
    expect(h.logs.raw()).not.toContain(oldest);
    expect(h.logs.lines().find((l) => l.event === "session.operator-command")).toMatchObject({
      step: "stuck-endings",
      count: 2,
    });
  });

  it("refuses to list when standard output is not a terminal, and reads nothing", async () => {
    h = harness();
    const sessionId = await endingAt(h);
    h.jump(2 * HOUR);
    const store = { ...h.memory, listStuckEndings: jest.fn(), countSessions: jest.fn() };
    const io = streams();
    expect(await stuckEndings([], deps(false, io, store as unknown as SessionStore))).toBe(2);
    expect(io.out()).toBe("");
    expect(io.err()).toMatch(/only at a terminal.*--count-only/);
    expect(io.err()).not.toContain(sessionId);
    expect(store.listStuckEndings).not.toHaveBeenCalled();
  });

  it("--count-only prints only the number, at a terminal or not", async () => {
    h = harness();
    const first = await endingAt(h);
    await endingAt(h);
    h.jump(2 * HOUR);
    for (const isTTY of [false, true]) {
      const io = streams();
      expect(await stuckEndings(["--count-only"], deps(isTTY, io))).toBe(0);
      expect(io.out()).toBe("2\n");
    }
    expect(h.logs.raw()).not.toContain(first);
  });

  it("refuses unknown arguments with the usage line", async () => {
    h = harness();
    const io = streams();
    expect(await stuckEndings(["--all"], deps(true, io))).toBe(2);
    expect(await stuckEndings(["--count-only", "x"], deps(true, io))).toBe(2);
    expect(io.err()).toMatch(/usage: stuck-endings \[--count-only\]/);
  });

  it("answers 1 with the code only when the store fails", async () => {
    h = harness({ fault: (op) => (op === "listStuckEndings" ? "STORE_UNAVAILABLE" : undefined) });
    const io = streams();
    expect(await stuckEndings([], deps(true, io))).toBe(1);
    expect(io.err()).toBe("stuck-endings: the session store did not answer (STORE_UNAVAILABLE)\n");
    expect(LISTING_LIMIT).toBe(1_000);
  });
});

describe("continue-endings", () => {
  let h: Harness;
  afterEach(() => h?.stop());

  const run = (args: string[], io = streams()) =>
    settle(h, continueEndings(args, { unit: h.unit, streams: io.s }), 120 * S).then((code) => ({
      code,
      out: io.out(),
      err: io.err(),
    }));

  it("continues one stuck session once its owner is back, and ends it", async () => {
    h = harness();
    const owner = h.stubs.owners["findings-report"];
    owner.behaviour = "fail";
    const sessionId = await endingAt(h);
    await settle(h, h.unit.service.idleSweep.run());
    expect(await stateOf(h, sessionId)).toBe("ENDING");
    owner.behaviour = "ok";
    h.jump(2 * HOUR);
    const answer = await run([sessionId]);
    expect(answer).toEqual({
      code: 0,
      out: "continue-endings: continued 1: 1 deleted, 0 still pending\n",
      err: "",
    });
    expect(await stateOf(h, sessionId)).toBe("ENDED");
    // Safe to repeat: the second run finds the ending finished.
    expect((await run([sessionId])).out).toMatch(/already finished/);
    expect(h.logs.raw()).not.toContain(sessionId);
  });

  it("--all continues every due ENDING session once, and leaves one still waiting for its time", async () => {
    h = harness();
    const a = await endingAt(h);
    const b = await endingAt(h);
    const waiting = await endingAt(h);
    const taken = await h.memory.claimForRequest(waiting, {
      now: Date.now(),
      until: Date.now() + 2 * MIN,
    });
    if (!taken.ok || taken.value.kind !== "claimed") throw new Error("claim");
    await h.memory.endingWrite(
      taken.value.claim,
      { nextAttemptAt: Date.now() + 10 * MIN },
      { release: true },
    );
    const answer = await run(["--all"]);
    expect(answer.out).toBe("continue-endings: continued 2: 2 deleted, 0 still pending\n");
    expect([await stateOf(h, a), await stateOf(h, b), await stateOf(h, waiting)]).toEqual([
      "ENDED",
      "ENDED",
      "ENDING",
    ]);
  });

  it("one visit per session per invocation, even when an owner fails at once", async () => {
    h = harness();
    h.stubs.owners["bill-analysis"].behaviour = "fail";
    const sessions = [await endingAt(h), await endingAt(h), await endingAt(h)];
    const answer = await run(["--all"]);
    expect(answer.out).toBe("continue-endings: continued 3: 0 deleted, 3 still pending\n");
    for (const id of sessions) expect(await stateOf(h, id)).toBe("ENDING");
    expect(h.logs.lines().find((l) => l.event === "session.operator-command")).toMatchObject({
      step: "continue-endings",
      processed: 3,
      count: 0,
      failed: 3,
    });
  });

  it("a session waiting for its next attempt is left for its time (R-16)", async () => {
    h = harness();
    h.stubs.cancel.behaviour = "fail";
    const sessionId = await endingAt(h);
    await settle(h, h.unit.service.idleSweep.run()); // the cancel fails: next attempt in 1 s
    const calls = h.stubs.cancel.calls;
    const answer = await run([sessionId]);
    expect(answer.out).toMatch(/waiting for its next attempt time/);
    expect(h.stubs.cancel.calls).toBe(calls);
  });

  it("makes no attempt on a session another runner holds", async () => {
    h = harness();
    const sessionId = await endingAt(h);
    const held = await h.memory.claimForRequest(sessionId, {
      now: Date.now(),
      until: Date.now() + 2 * MIN,
    });
    expect(held.ok && held.value.kind).toBe("claimed");
    const answer = await run([sessionId]);
    expect(answer.out).toMatch(/another runner holds it/);
    expect(h.stubs.cancel.calls).toBe(0);
  });

  it("refuses a session that is not ENDING, and changes nothing", async () => {
    h = harness();
    const sessionId = await h.start();
    const answer = await run([sessionId]);
    expect(answer.code).toBe(2);
    expect(answer.err).toBe("continue-endings: that session is not ENDING; nothing was changed\n");
    expect(answer.err).not.toContain(sessionId);
    expect(await stateOf(h, sessionId)).toBe("ACTIVE");
  });

  it("refuses a malformed ID and a wrong argument count", async () => {
    h = harness();
    expect((await run(["not-an-id"])).code).toBe(2);
    expect((await run([])).err).toMatch(/usage: continue-endings <session-id> \| --all/);
    expect((await run(["--all", "--all"])).code).toBe(2);
  });

  it("answers 1 when the store fails", async () => {
    h = harness({ fault: (op) => (op === "claimNextForSweep" ? "STORE_UNAVAILABLE" : undefined) });
    const answer = await run(["--all"]);
    expect(answer.code).toBe(1);
    expect(answer.err).toMatch(/STORE_UNAVAILABLE/);
  });
});

describe("the operator start-up", () => {
  it("needs the worker credential and refuses the app's", () => {
    const worker = "postgres://w@db/hbc?sslmode=verify-full";
    expect(readOperatorConfig({ APP_BUILD_PROFILE: "test" })).toMatchObject({
      ok: false,
      error: { reason: expect.stringMatching(/SESSION_PRIVACY_WORKER_DATABASE_URL/) },
    });
    expect(
      readOperatorConfig({
        APP_BUILD_PROFILE: "test",
        SESSION_PRIVACY_WORKER_DATABASE_URL: worker,
        SESSION_PRIVACY_APP_DATABASE_URL: "postgres://a@db/hbc",
      }),
    ).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    const read = readOperatorConfig({
      APP_BUILD_PROFILE: "test",
      SESSION_PRIVACY_WORKER_DATABASE_URL: worker,
    });
    expect(read.ok && read.value.config.process).toBe("operator");
    const env: Record<string, string | undefined> = {
      SESSION_PRIVACY_WORKER_DATABASE_URL: worker,
      APP_BUILD_PROFILE: "test",
    };
    forgetSessionCredentials(env);
    expect(env).toEqual({ APP_BUILD_PROFILE: "test" });
  });

  it("is never given a failing store answer as success", async () => {
    const h = harness();
    try {
      const store = {
        countSessions: async () => fail("STORE_UNAVAILABLE", "synthetic"),
        listStuckEndings: async () => ok([]),
      } as unknown as SessionStore;
      const io = streams();
      const code = await stuckEndings(["--count-only"], {
        store,
        now: () => Date.now(),
        streams: io.s,
        isTTY: false,
      });
      expect(code).toBe(1);
      expect(io.out()).toBe("");
    } finally {
      h.stop();
    }
  });
});

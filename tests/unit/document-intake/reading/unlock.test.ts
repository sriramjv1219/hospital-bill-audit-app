// Business-logic tests for protected PDFs (code-generation Step 47; W5; BR5.1 to BR5.5; S10, S11;
// NFR7.11, NFR8.7). The in-memory profile with the scripted fake renderer, which answers
// `wrong-password` unless the request carries the right synthetic password. The process-list part
// of S10 runs with the real child-process renderer in
// tests/renderer/document-intake/unlock.test.ts. Synthetic passwords and bytes only.
import type { FileId, SessionId } from "@/contracts/types/ids";
import { MAX_SPLIT_ATTEMPTS } from "@/units/document-intake/files/keys";
import { captureLogs, type CapturedLogs } from "../../contracts/harness/logCapture";
import {
  okRun,
  outcomeRun,
  OTHER_SESSION,
  SESSION,
  setUp,
  syntheticFile,
  type Harness,
} from "../uploads/harness";
import { answerBytes, type SeenRequest } from "../render/fakeRenderer";

const RIGHT = "synthetic-right-7Q";
const WRONG = (n: number) => `synthetic-wrong-${n}`;

/** Wrong-password for every password but RIGHT, which cuts `pages` pages. */
function passwordScript(pages = 2) {
  const good = okRun(pages);
  return (run: number, request: SeenRequest) =>
    request.password === RIGHT
      ? good(run, request)
      : request.password === ""
        ? outcomeRun("encrypted")(run, request)
        : {
            answer: answerBytes({
              requestId: request.header.requestId,
              outcome: "wrong-password" as const,
            }),
          };
}

/** A locked file: uploaded, then completed without a password. */
async function locked(h: Harness, seed = 1, sessionId: SessionId = SESSION): Promise<FileId> {
  h.state.script = passwordScript();
  await h.stage(sessionId);
  const fileId = await h.upload(syntheticFile("pdf", 1_500, seed), { sessionId });
  const answer = await h.complete(fileId, sessionId);
  if (answer.ok || answer.error.code !== "PASSWORD_REQUIRED") throw new Error("not locked");
  return fileId;
}

const unlock = (h: Harness, fileId: FileId, password: string | Uint8Array, s = SESSION) =>
  h.service.unlockPdf({ sessionId: s, fileId, password });

const keysAfter = (h: Harness, fileId: FileId) =>
  h.bytes.keysOf(SESSION, fileId).map((k) => k.split("/").slice(3).join("/"));

let logs: CapturedLogs;
beforeEach(() => {
  logs = captureLogs();
});
afterEach(() => logs.stop());

describe("unlockPdf (W5, S10 and S11)", () => {
  it("S10: answers attempts left 4, 3, 2, 1, then the right password cuts the file", async () => {
    const h = setUp();
    const fileId = await locked(h);
    const left: unknown[] = [];
    for (let n = 1; n <= 4; n += 1) {
      const answer = await unlock(h, fileId, WRONG(n));
      expect(!answer.ok && answer.error.code).toBe("PASSWORD_WRONG");
      left.push(!answer.ok && answer.error.attemptsLeft);
    }
    expect(left).toEqual([4, 3, 2, 1]);
    expect((await unlock(h, fileId, RIGHT)).ok).toBe(true);
    expect(await h.record(fileId)).toMatchObject({ uploadState: "complete", pageCount: 2 });
    expect(await h.pagesOf(fileId)).toHaveLength(2);
  });

  it("S10: the listing shows the attempts left on the locked file", async () => {
    const h = setUp();
    const fileId = await locked(h);
    await unlock(h, fileId, WRONG(1));
    await unlock(h, fileId, WRONG(2));
    const listing = await h.service.listFiles(SESSION);
    expect(listing.ok && listing.value.files[0]).toMatchObject({
      uploadState: "locked",
      passwordProtected: true,
      attemptsLeft: 3,
    });
  });

  it("S11: the fifth wrong password refuses the file with PASSWORD_ATTEMPTS_USED and keeps no byte", async () => {
    const h = setUp();
    const fileId = await locked(h);
    for (let n = 1; n <= 4; n += 1) await unlock(h, fileId, WRONG(n));
    const fifth = await unlock(h, fileId, WRONG(5));
    expect(!fifth.ok && fifth.error.code).toBe("PASSWORD_ATTEMPTS_USED");
    expect(await h.record(fileId)).toMatchObject({
      uploadState: "refused",
      refusalCode: "PASSWORD_ATTEMPTS_USED",
      wrongPasswordCount: 5,
    });
    expect(keysAfter(h, fileId)).toEqual([]);
    expect(await h.pagesOf(fileId)).toEqual([]);
    const again = await unlock(h, fileId, RIGHT);
    expect(!again.ok && again.error.code).toBe("PASSWORD_ATTEMPTS_USED");
  });

  it("S11: Skip removes the refused file and leaves the other files as they were", async () => {
    const h = setUp();
    h.state.script = okRun(1);
    await h.stage();
    const other = await h.upload(syntheticFile("pdf", 900, 7));
    expect((await h.complete(other)).ok).toBe(true);
    const before = await h.record(other);
    const fileId = await locked(h, 2);
    for (let n = 1; n <= 5; n += 1) await unlock(h, fileId, WRONG(n));
    expect((await h.service.removeFile({ sessionId: SESSION, fileId })).ok).toBe(true);
    const listing = await h.service.listFiles(SESSION);
    expect(listing.ok && listing.value.files.map((f) => f.fileId)).toEqual([other]);
    expect(await h.record(other)).toEqual(before);
  });

  it("the first lock and five wrong passwords never use more than one split attempt", async () => {
    const h = setUp();
    const fileId = await locked(h);
    expect((await h.record(fileId))?.splitAttempt).toBe(1);
    for (let n = 1; n <= 4; n += 1) {
      await unlock(h, fileId, WRONG(n));
      const r = await h.record(fileId);
      expect(r).toMatchObject({ uploadState: "locked", wrongPasswordCount: n, splitAttempt: 1 });
    }
    await unlock(h, fileId, WRONG(5));
    const r = await h.record(fileId);
    expect(r?.wrongPasswordCount).toBe(5);
    expect(r?.splitAttempt).toBe(1);
    expect(r?.splitAttempt).toBeLessThan(MAX_SPLIT_ATTEMPTS);
  });

  it("the right password after four wrong ones uses split attempt 2, under the limit", async () => {
    const h = setUp();
    const fileId = await locked(h);
    for (let n = 1; n <= 4; n += 1) await unlock(h, fileId, WRONG(n));
    await unlock(h, fileId, RIGHT);
    const r = await h.record(fileId);
    expect(r).toMatchObject({ uploadState: "complete", wrongPasswordCount: 4, splitAttempt: 2 });
    expect(keysAfter(h, fileId)).toEqual(["a2/p1", "a2/p2"]);
  });

  it("deletes the original once the parts exist (BR5.5)", async () => {
    const h = setUp();
    const fileId = await locked(h);
    expect(keysAfter(h, fileId)).toEqual(["o"]);
    await unlock(h, fileId, RIGHT);
    expect(keysAfter(h, fileId)).not.toContain("o");
  });

  it("sends the password only after the 4-byte length on standard input, one attempt per call", async () => {
    const h = setUp();
    const fileId = await locked(h);
    const opened = h.transport.opened;
    await unlock(h, fileId, WRONG(1));
    expect(h.transport.opened).toBe(opened + 1);
    const seen = h.transport.seen.at(-1)!;
    expect(seen.password).toBe(WRONG(1));
    expect(JSON.stringify(seen.header)).not.toContain(WRONG(1));
  });

  it("overwrites a password buffer it was given, whatever the answer", async () => {
    const h = setUp();
    const fileId = await locked(h);
    const wrong = new TextEncoder().encode(WRONG(1));
    await unlock(h, fileId, wrong);
    expect([...wrong].every((b) => b === 0)).toBe(true);
    const right = new TextEncoder().encode(RIGHT);
    expect((await unlock(h, fileId, right)).ok).toBe(true);
    expect([...right].every((b) => b === 0)).toBe(true);
  });

  it("S10: no password is in a log line, an error or the store", async () => {
    const h = setUp();
    const fileId = await locked(h);
    const answers = [];
    for (let n = 1; n <= 4; n += 1) answers.push(await unlock(h, fileId, WRONG(n)));
    answers.push(await unlock(h, fileId, RIGHT));
    const everything = JSON.stringify({
      logs: logs.raw(),
      answers,
      files: await h.record(fileId),
      pages: await h.pagesOf(fileId),
    });
    for (const p of [RIGHT, WRONG(1), WRONG(2), WRONG(3), WRONG(4)]) {
      expect(everything).not.toContain(p);
    }
  });

  it("answers success again for a file already unlocked, without a renderer run", async () => {
    const h = setUp();
    const fileId = await locked(h);
    await unlock(h, fileId, RIGHT);
    const opened = h.transport.opened;
    expect((await unlock(h, fileId, WRONG(1))).ok).toBe(true);
    expect(h.transport.opened).toBe(opened);
  });

  it("refuses a file that is not locked with VALIDATION_FAILED", async () => {
    const h = setUp();
    h.state.script = okRun(1);
    await h.stage();
    const fileId = await h.upload(syntheticFile("pdf", 800, 3));
    const answer = await unlock(h, fileId, RIGHT);
    expect(!answer.ok && answer.error.code).toBe("VALIDATION_FAILED");
  });

  it("answers NOT_FOUND for another session's file", async () => {
    const h = setUp();
    const fileId = await locked(h);
    await h.stage(OTHER_SESSION);
    const answer = await unlock(h, fileId, RIGHT, OTHER_SESSION);
    expect(!answer.ok && answer.error.code).toBe("NOT_FOUND");
  });

  it("an unreachable renderer leaves the file locked with its count unchanged", async () => {
    const h = setUp();
    const fileId = await locked(h);
    await unlock(h, fileId, WRONG(1));
    h.state.script = () => ({ answer: [], end: "unreachable" });
    const answer = await unlock(h, fileId, RIGHT);
    expect(answer.ok).toBe(false);
    expect(await h.record(fileId)).toMatchObject({
      uploadState: "locked",
      wrongPasswordCount: 1,
    });
    h.state.script = passwordScript();
    expect((await unlock(h, fileId, RIGHT)).ok).toBe(true);
  });

  it("refuses a locked file whose split attempts are used up as FILE_DAMAGED", async () => {
    const h = setUp();
    const fileId = await locked(h);
    await h.store.withSessionLock(SESSION, {}, async (tx) => {
      await tx.updateFile(fileId, { splitAttempt: MAX_SPLIT_ATTEMPTS });
      return { ok: true, value: undefined };
    });
    const opened = h.transport.opened;
    const answer = await unlock(h, fileId, RIGHT);
    expect(!answer.ok && answer.error.code).toBe("FILE_DAMAGED");
    expect(h.transport.opened).toBe(opened);
    expect(keysAfter(h, fileId)).toEqual([]);
  });

  it("answers SESSION_INVALID once the session's deletion has started", async () => {
    const h = setUp();
    const fileId = await locked(h);
    await h.store.withSessionLock(SESSION, {}, async (tx) => {
      await tx.markDeletionStarted(h.clock.now());
      return { ok: true, value: undefined };
    });
    const answer = await unlock(h, fileId, RIGHT);
    expect(!answer.ok && answer.error.code).toBe("SESSION_INVALID");
  });
});

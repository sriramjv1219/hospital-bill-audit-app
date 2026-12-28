// Step 10: the four Bolt 1 failure paths (functional-spec.md section 7; NFR8.2, NFR8.3;
// BR5.3, BR5.6, BR5.9, BR5.10, BR10.2).
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { SessionDataOwner } from "@/contracts/types/interfaces/c6";
import { fail, ok } from "@/contracts/server/errors/result";
import type { DeletionOwner } from "@/contracts/server/registry/sessionKeyed";
import { CHUNK_SIZE } from "@/contracts/server/schemas/operations";
import { createContainer } from "@/contracts/standins/container";
import { FaultyBytes, syntheticFile } from "../../document-intake/uploads/harness";
import { captureLogs, type CapturedLogs } from "../harness/logCapture";
import {
  openSession,
  processAll,
  readFixture,
  reportOf,
  sessionStateOf,
  testContainer,
  upload,
  type TestContainer,
} from "../harness/standIns";

function code(result: Result<unknown>) {
  return result.ok ? "OK" : result.error.code;
}

describe("Bolt 1 failure paths", () => {
  let env: TestContainer;
  let logs: CapturedLogs;
  beforeEach(() => (logs = captureLogs()));
  afterEach(async () => {
    logs.stop();
    await env?.cleanup();
  });

  it("1. the original is deleted when reading fails: no original, chunk or temporary copy left (FR2.3)", async () => {
    env = await testContainer();
    const sessionId = await openSession(env.c);
    const bill = await readFixture("skeleton-bill-fail.pdf");
    await upload(env.c, sessionId, bill);
    await processAll(env.c, sessionId);
    const progress = await env.c.caseProcessing.progress(sessionId);
    expect(progress.ok && progress.value.failedPages).toBe(1);
    expect(await env.c.tempFiles.listFiles(sessionId)).toEqual(ok([]));
    // The report is still built, with no finding from the unread page (findings-report W4).
    const report = await reportOf(env.c, sessionId);
    expect(report.ok && report.value.findingsByCategory.groups).toEqual([]);
    await env.c.sessionPrivacy.discardEverything(sessionId);
    expect(await env.leftovers()).toEqual([]);
    expect(logs.raw()).not.toContain("marked to fail reading");
  });

  // Since code-generation Step 50 the container's C8 is the document-intake unit: the chunks go to
  // its byte store (in memory here, so the test can see every key), after the bill stage.
  async function announced(env: TestContainer, sessionId: SessionId, size: number) {
    await env.c.documentIntake.setBillStage({ sessionId, billStage: "at-discharge" });
    const answer = await env.c.documentIntake.announceFile({
      sessionId,
      fileName: "bill.pdf",
      sizeBytes: size,
      sha256: "a".repeat(64),
      mediaType: "application/pdf",
      groupingKey: "g1",
    });
    if (!answer.ok) throw new Error(`announce failed: ${answer.error.code}`);
    return answer.value.fileId;
  }

  it("2a. a chunk that reaches the owner after deletion started gets SESSION_INVALID, and nothing remains (BR5.9)", async () => {
    const bytesStore = new FaultyBytes();
    env = await testContainer({ intake: { bytes: bytesStore } });
    const sessionId = await openSession(env.c);
    // A first chunk of the full 4 MiB, so a second, late one is still to come.
    const first = syntheticFile("pdf", CHUNK_SIZE, 3);
    const bytes = syntheticFile("pdf", 40, 5).subarray(8);
    const fileId = await announced(env, sessionId, first.byteLength + bytes.byteLength);
    expect(
      code(await env.c.documentIntake.appendChunk({ sessionId, fileId, offset: 0, bytes: first })),
    ).toBe("OK");
    expect(bytesStore.keysOf(sessionId)).not.toEqual([]);
    // The request resolved its session before deletion, but its chunk arrives while the owner's
    // deletion is under way (its key deletes held).
    const resolved = await env.c.sessionPrivacy.resolveSession({ cookieValue: sessionId });
    expect(resolved.ok).toBe(true);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    bytesStore.before = async (op) => {
      if (op === "deleteKeys") await held;
    };
    const discarding = env.c.sessionPrivacy.discardEverything(sessionId);
    await new Promise((r) => setTimeout(r, 20));
    const late = await env.c.documentIntake.appendChunk({
      sessionId,
      fileId,
      offset: first.byteLength,
      bytes,
    });
    expect(code(late)).toBe("SESSION_INVALID");
    bytesStore.before = undefined;
    release();
    await discarding;
    expect(bytesStore.keysOf(sessionId)).toEqual([]);
    expect(await env.leftovers()).toEqual([]);
    expect(await sessionStateOf(env.c, sessionId)).toBe("ENDED");
    // Once the deletion finished the unit holds no record of the session (its W15 deletes the
    // checklist row last), so a later chunk finds no file and nothing is written.
    const later = await env.c.documentIntake.appendChunk({
      sessionId,
      fileId,
      offset: first.byteLength,
      bytes,
    });
    expect(code(later)).toBe("NOT_FOUND");
    expect(bytesStore.keysOf(sessionId)).toEqual([]);
  });

  // The unit's first form of W15 (Step 17) does not wait for a write under way: the held chunk
  // finishes, finds the deletion started and is refused, and nothing is left. Waiting for writes
  // under way (BR8.4) comes with Step 56.
  it("2b. a chunk held mid-write when deletion starts is refused once it finishes; nothing is left (BR5.9)", async () => {
    const bytesStore = new FaultyBytes();
    env = await testContainer({ intake: { bytes: bytesStore } });
    const sessionId = await openSession(env.c);
    const bytes = syntheticFile("pdf", 40, 4);
    const fileId = await announced(env, sessionId, bytes.byteLength);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    bytesStore.before = async (op) => {
      if (op === "putChunk") await held;
    };
    const chunk = env.c.documentIntake.appendChunk({ sessionId, fileId, offset: 0, bytes });
    await new Promise((r) => setTimeout(r, 10));
    const discarding = env.c.sessionPrivacy.discardEverything(sessionId);
    await new Promise((r) => setTimeout(r, 10));
    expect(await sessionStateOf(env.c, sessionId)).toBe("ENDING");
    release();
    expect(code(await chunk)).toBe("SESSION_INVALID");
    expect(await discarding).toEqual(ok({ deletionStarted: true, deletionConfirmed: true }));
    expect(bytesStore.keysOf(sessionId)).toEqual([]);
    expect(await env.leftovers()).toEqual([]);
    expect(await sessionStateOf(env.c, sessionId)).toBe("ENDED");
  });

  // Since session-privacy Step 25 the container's C7 is the real unit: an end request makes the
  // attempts that fit its answer time, and the ending runner (which the idle sweep calls from
  // Step 33) continues the rest, asking only the owner still unconfirmed.
  it("3. an owner fails its first deletes: ENDING with deletion-pending; the runner ends it, asking only that owner again", async () => {
    const calls: Partial<Record<DeletionOwner, number>> = {};
    let failing = true;
    const wrapOwner = (unit: DeletionOwner, owner: SessionDataOwner): SessionDataOwner => ({
      listSessionKeyedEntities: () => owner.listSessionKeyedEntities(),
      deleteSessionData: async (sessionId) => {
        calls[unit] = (calls[unit] ?? 0) + 1;
        if (unit === "findings-report" && failing) {
          return fail("STORE_UNAVAILABLE", "synthetic store outage");
        }
        return owner.deleteSessionData(sessionId);
      },
    });
    env = await testContainer({ wrapOwner });
    const sessionId = await openSession(env.c);
    await upload(env.c, sessionId, await readFixture("skeleton-bill.pdf"));
    await processAll(env.c, sessionId);

    const ended = await env.c.sessionPrivacy.endSession({ sessionId, reason: "finished" });
    expect(ended).toEqual(ok({ ending: true, deletionConfirmed: false }));
    expect(await sessionStateOf(env.c, sessionId)).toBe("ENDING");
    expect(logs.alerts()).toEqual([
      expect.objectContaining({ event: "alert.session-privacy.deletion-pending" }),
    ]);
    expect(code(await env.c.sessionPrivacy.resolveSession({ cookieValue: sessionId }))).toBe(
      "SESSION_INVALID",
    );
    const firstAttempts = calls["findings-report"] ?? 0;
    expect(firstAttempts).toBeGreaterThanOrEqual(1);

    failing = false;
    // The claim of the request is released once its last attempt is recorded (at most 1 s, scaled).
    await new Promise((r) => setTimeout(r, 1_200));
    const unit = env.c.sessionPrivacyUnit;
    const claimed = await unit.store.claimForRequest(sessionId, {
      now: Date.now(),
      until: Date.now() + unit.settings.durations.claim,
    });
    if (!claimed.ok || claimed.value.kind !== "claimed") throw new Error("claim");
    const outcome = await unit.runner.run(claimed.value.claim, {
      startBy: Number.POSITIVE_INFINITY,
      limitBy: Number.POSITIVE_INFINITY,
    });
    expect(outcome).toEqual({ stop: "deleted", deleted: true });
    expect(await sessionStateOf(env.c, sessionId)).toBe("ENDED");
    expect(calls).toEqual({
      "document-intake": 1,
      "bill-analysis": 1,
      "case-processing": 1,
      "findings-report": firstAttempts + 1,
      "feedback-insights": 1,
    });
    expect(await env.leftovers()).toEqual([]);
  });

  it("4. deletion list drift: an owner leaving out an entity, or an unwired owner, stops start-up (BR5.3, BR5.8)", () => {
    const config = {
      profile: "test" as const,
      siteOrigin: "http://localhost:3100",
      tmpRoot: "/tmp",
      betaEnabled: false as const,
    };
    const dropEntity = (unit: DeletionOwner, owner: SessionDataOwner): SessionDataOwner =>
      unit === "document-intake"
        ? {
            deleteSessionData: (s) => owner.deleteSessionData(s),
            listSessionKeyedEntities: () => ["UploadedFile"],
          }
        : owner;
    expect(() => createContainer(config, { wrapOwner: dropEntity })).toThrow(/not wired correctly/);
    const unwire = (unit: DeletionOwner, owner: SessionDataOwner) =>
      (unit === "case-processing" ? undefined : owner) as SessionDataOwner;
    expect(() => createContainer(config, { wrapOwner: unwire })).toThrow(
      /case-processing is not wired/,
    );
  });

  it("ending a session mid-job cancels the job first; no data appears afterwards (BR5.7)", async () => {
    let releaseRead!: () => void;
    env = await testContainer({
      adapter: {
        name: "recorded-output",
        schemaVersion: 1,
        readPage: () =>
          new Promise(
            (resolve) => (releaseRead = () => resolve(fail("READ_REJECTED", "synthetic"))),
          ),
      },
    });
    const sessionId = await openSession(env.c);
    await upload(env.c, sessionId, await readFixture("skeleton-bill.pdf"));
    await env.c.caseProcessing.startJob({ sessionId, from: "read" });
    await new Promise((r) => setTimeout(r, 20));
    const ending = env.c.sessionPrivacy.discardEverything(sessionId);
    await new Promise((r) => setTimeout(r, 10));
    releaseRead();
    await ending;
    await env.c.caseProcessing.jobSettled(sessionId);
    expect(await sessionStateOf(env.c, sessionId)).toBe("ENDED");
    expect(code(await env.c.billAnalysis.viewCase(sessionId))).toBe("NOT_FOUND");
    expect(code(await reportOf(env.c, sessionId))).toBe("NOT_FOUND");
    expect(code(await env.c.caseProcessing.progress(sessionId))).toBe("NOT_FOUND");
    expect(await env.leftovers()).toEqual([]);
  });
});

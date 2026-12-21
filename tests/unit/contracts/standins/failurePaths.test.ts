// Step 10: the four Bolt 1 failure paths (functional-spec.md section 7; NFR8.2, NFR8.3;
// BR5.3, BR5.6, BR5.9, BR5.10, BR10.2).
import type { Result } from "@/contracts/types/errors";
import type { SessionDataOwner } from "@/contracts/types/interfaces/c6";
import { fail, ok } from "@/contracts/server/errors/result";
import type { DeletionOwner } from "@/contracts/server/registry/sessionKeyed";
import { createContainer } from "@/contracts/standins/container";
import { captureLogs, type CapturedLogs } from "../harness/logCapture";
import {
  openSession,
  processAll,
  readFixture,
  reportOf,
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

  it("2a. a chunk that reaches the owner after deletion started gets SESSION_INVALID, and nothing remains (BR5.9)", async () => {
    env = await testContainer();
    const sessionId = await openSession(env.c);
    const bytes = new TextEncoder().encode("synthetic chunk for the late-write test");
    const announced = await env.c.documentIntake.announceFile({
      sessionId,
      fileName: "bill.pdf",
      sizeBytes: bytes.byteLength * 2,
      sha256: "a".repeat(64),
      mediaType: "application/pdf",
      groupingKey: "g1",
    });
    const fileId = announced.ok ? announced.value.fileId : (undefined as never);
    await env.c.documentIntake.appendChunk({ sessionId, fileId, offset: 0, bytes });
    // The request resolved its session before deletion, but its chunk arrives afterwards.
    const resolved = await env.c.sessionPrivacy.resolveSession({ cookieValue: sessionId });
    expect(resolved.ok).toBe(true);
    await env.c.sessionPrivacy.discardEverything(sessionId);
    const late = await env.c.documentIntake.appendChunk({
      sessionId,
      fileId,
      offset: bytes.byteLength,
      bytes,
    });
    expect(code(late)).toBe("SESSION_INVALID");
    expect(await env.leftovers()).toEqual([]);
    expect(env.c.sessionPrivacy.sessionState(sessionId)).toBe("ENDED");
  });

  it("2b. a chunk held mid-write when deletion starts finishes first; deletion then removes it (BR5.9)", async () => {
    env = await testContainer();
    const sessionId = await openSession(env.c);
    const bytes = new TextEncoder().encode("synthetic chunk held mid-write");
    const announced = await env.c.documentIntake.announceFile({
      sessionId,
      fileName: "bill.pdf",
      sizeBytes: bytes.byteLength,
      sha256: "a".repeat(64),
      mediaType: "application/pdf",
      groupingKey: "g1",
    });
    const fileId = announced.ok ? announced.value.fileId : (undefined as never);
    const original = env.c.tempFiles.append.bind(env.c.tempFiles);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    jest.spyOn(env.c.tempFiles, "append").mockImplementation(async (...args) => {
      await held;
      return original(...args);
    });
    const chunk = env.c.documentIntake.appendChunk({ sessionId, fileId, offset: 0, bytes });
    await new Promise((r) => setTimeout(r, 10));
    const discarding = env.c.sessionPrivacy.discardEverything(sessionId);
    await new Promise((r) => setTimeout(r, 10));
    expect(env.c.sessionPrivacy.sessionState(sessionId)).toBe("ENDING");
    release();
    expect(code(await chunk)).toBe("OK");
    expect(await discarding).toEqual(ok({ deletionStarted: true }));
    expect(await env.leftovers()).toEqual([]);
    expect(env.c.sessionPrivacy.sessionState(sessionId)).toBe("ENDED");
  });

  it("3. an owner fails its first delete: ENDING with an alert; one sweep run ends it, asking only that owner again", async () => {
    const calls: Partial<Record<DeletionOwner, number>> = {};
    let failuresLeft = 6; // every attempt of the first endSession: 1 + 5 retries
    const wrapOwner = (unit: DeletionOwner, owner: SessionDataOwner): SessionDataOwner => ({
      listSessionKeyedEntities: () => owner.listSessionKeyedEntities(),
      deleteSessionData: async (sessionId) => {
        calls[unit] = (calls[unit] ?? 0) + 1;
        if (unit === "findings-report" && failuresLeft > 0) {
          failuresLeft -= 1;
          return fail("STORE_UNAVAILABLE", "synthetic store outage");
        }
        return owner.deleteSessionData(sessionId);
      },
    });
    env = await testContainer({ wrapOwner });
    const sessionId = await openSession(env.c);
    await upload(env.c, sessionId, await readFixture("skeleton-bill.pdf"));
    await processAll(env.c, sessionId);

    await env.c.sessionPrivacy.endSession({ sessionId, reason: "finished" });
    expect(env.c.sessionPrivacy.sessionState(sessionId)).toBe("ENDING");
    expect(logs.alerts()).toEqual([
      expect.objectContaining({
        event: "alert.owner-delete-failed",
        step: "delete-findings-report",
      }),
    ]);
    expect(code(await env.c.sessionPrivacy.resolveSession({ cookieValue: sessionId }))).toBe(
      "SESSION_INVALID",
    );

    expect(await env.c.sessionPrivacy.idleSweep.run()).toEqual(ok({ processed: 1 }));
    expect(env.c.sessionPrivacy.sessionState(sessionId)).toBe("ENDED");
    expect(calls).toEqual({
      "document-intake": 1,
      "bill-analysis": 1,
      "case-processing": 1,
      "findings-report": 7,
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
    expect(env.c.sessionPrivacy.sessionState(sessionId)).toBe("ENDED");
    expect(code(await env.c.billAnalysis.viewCase(sessionId))).toBe("NOT_FOUND");
    expect(code(await reportOf(env.c, sessionId))).toBe("NOT_FOUND");
    expect(code(await env.c.caseProcessing.progress(sessionId))).toBe("NOT_FOUND");
    expect(await env.leftovers()).toEqual([]);
  });
});

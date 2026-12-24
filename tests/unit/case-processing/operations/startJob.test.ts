// case-processing code-generation Step 20: `startJob` on the in-memory store (W1, W2; BR1.1 to
// BR1.3, BR2.1 to BR2.3, BR2.8, BR2.9; CN-CP2, CN-CP4). Synthetic pages only.
import type { FileId, SessionId } from "@/contracts/types/ids";
import { fail } from "@/contracts/server/errors/result";
import { setLogDestination } from "@/contracts/server/log/logger";
import { startJob } from "@/units/case-processing/operations/startJob";
import { registerCaseProcessingLogValues } from "@/units/case-processing/telemetry/logValues";
import {
  claim,
  codeOf,
  endClaimed,
  newFile,
  newSession,
  operationsContext,
  pagesOf,
  pagesStub,
} from "../support";

async function jobsOf(
  store: { readSession(s: SessionId): Promise<unknown> },
  sessionId: SessionId,
) {
  const view = (await store.readSession(sessionId)) as {
    ok: boolean;
    value: { jobs: { state: string; fromStep: string; onlyFileIds?: FileId[]; kind: string }[] };
  };
  return view.value.jobs;
}

describe("startJob", () => {
  let sessionId: SessionId;
  let fileA: FileId;
  let stub: ReturnType<typeof pagesStub>;
  let queuedCalls: number;
  let env: ReturnType<typeof operationsContext>;

  beforeEach(() => {
    registerCaseProcessingLogValues();
    sessionId = newSession();
    fileA = newFile();
    stub = pagesStub(new Map([[sessionId, pagesOf(fileA, 3)]]));
    queuedCalls = 0;
    env = operationsContext({ intake: stub.intake, onQueued: () => void (queuedCalls += 1) });
  });

  const start = (input: Record<string, unknown>) => startJob(env.context, { sessionId, ...input });

  it("queues the first run from read with five pending steps, and tells the worker (W1)", async () => {
    const started = await start({ from: "read" });
    expect(codeOf(started)).toBe("OK");
    const [job] = await jobsOf(env.store, sessionId);
    expect(job).toMatchObject({ kind: "first", state: "queued", fromStep: "read" });
    expect(queuedCalls).toBe(1);
    const view = await env.store.readSession(sessionId);
    expect(view.ok && view.value.processing).toMatchObject({
      createdAt: env.clock.now(),
      idleMs: 0,
      photoPagesSeen: false,
    });
  });

  it("answers JOB_RUNNING for a second start from read and keeps one job [S5]", async () => {
    await start({ from: "read" });
    expect(codeOf(await start({ from: "read" }))).toBe("JOB_RUNNING");
    expect(await jobsOf(env.store, sessionId)).toHaveLength(1);
  });

  it("answers VALIDATION_FAILED with no page to read and creates nothing (BR2.2)", async () => {
    stub.pages.set(sessionId, []);
    expect(codeOf(await start({ from: "read" }))).toBe("VALIDATION_FAILED");
    expect(await jobsOf(env.store, sessionId)).toHaveLength(0);
  });

  it("passes on pagesToProcess's failure as its documented code (CN-CP4)", async () => {
    stub.failNext(fail("SERVICE_UNAVAILABLE", "synthetic"));
    expect(codeOf(await start({ from: "read" }))).toBe("STORE_UNAVAILABLE");
    stub.failNext(fail("SESSION_INVALID", "synthetic"));
    expect(codeOf(await start({ from: "read" }))).toBe("SESSION_INVALID");
    stub.failNext(fail("INTERNAL", "synthetic"));
    expect(codeOf(await start({ from: "read" }))).toBe("INTERNAL");
    expect(await jobsOf(env.store, sessionId)).toHaveLength(0);
  });

  it("refuses an unknown field and a bad start with VALIDATION_FAILED (BR1.3)", async () => {
    expect(codeOf(await start({ from: "read", extra: 1 }))).toBe("VALIDATION_FAILED");
    expect(codeOf(await start({ from: "findings" }))).toBe("VALIDATION_FAILED");
    expect(codeOf(await startJob(env.context, { from: "read" }))).toBe("VALIDATION_FAILED");
    expect(stub.calls).toHaveLength(0);
  });

  it("refuses with SESSION_INVALID once deletion has started and creates nothing [S18]", async () => {
    await env.store.closeSession(sessionId, 86_400_000);
    expect(codeOf(await start({ from: "read", onlyFileId: fileA }))).toBe("SESSION_INVALID");
    expect(codeOf(await start({ from: "checks" }))).toBe("SESSION_INVALID");
    expect(stub.calls).toHaveLength(0);
    expect(await jobsOf(env.store, sessionId)).toHaveLength(0);
  });

  it("holds a line fix during a running job, from checks [S6]", async () => {
    await start({ from: "read" });
    await env.store.claimNext("w1", 45_000);
    const held = await start({ from: "checks" });
    expect(codeOf(held)).toBe("OK");
    const jobs = await jobsOf(env.store, sessionId);
    expect(jobs.map((j) => [j.state, j.fromStep])).toEqual([
      ["running", "read"],
      ["held", "checks"],
    ]);
    expect(queuedCalls).toBe(1);
  });

  it("merges a fix and an added document into one held read of that file [S7]", async () => {
    await start({ from: "read" });
    await env.store.claimNext("w1", 45_000);
    const fileB = newFile();
    stub.pages.set(sessionId, [...pagesOf(fileA, 3), ...pagesOf(fileB, 2)]);
    const first = await start({ from: "checks" });
    const second = await start({ from: "read", onlyFileId: fileB });
    expect(first.ok && second.ok && first.value.jobId === second.value.jobId).toBe(true);
    const held = (await jobsOf(env.store, sessionId)).filter((j) => j.state === "held");
    expect(held).toEqual([expect.objectContaining({ fromStep: "read", onlyFileIds: [fileB] })]);
  });

  it("joins two added files and drops the list for a later rebuild (BR2.3)", async () => {
    await start({ from: "read" });
    await env.store.claimNext("w1", 45_000);
    const fileB = newFile();
    const fileC = newFile();
    stub.pages.set(sessionId, [...pagesOf(fileB, 1), ...pagesOf(fileC, 1)]);
    await start({ from: "read", onlyFileId: fileB });
    await start({ from: "read", onlyFileId: fileC });
    let held = (await jobsOf(env.store, sessionId)).find((j) => j.state === "held");
    expect(held?.onlyFileIds).toEqual([fileB, fileC]);
    await start({ from: "bill-model" });
    held = (await jobsOf(env.store, sessionId)).find((j) => j.state === "held");
    expect(held).toMatchObject({ fromStep: "read", onlyFileIds: [fileB, fileC] });
  });

  it("queues an added document at once when nothing runs, reading only that file [S8]", async () => {
    await start({ from: "read" });
    await endClaimed(env.store, await claim(env.store), { state: "completed" });
    const fileB = newFile();
    stub.pages.set(sessionId, pagesOf(fileB, 2));
    expect(codeOf(await start({ from: "read", onlyFileId: fileB }))).toBe("OK");
    const queued = (await jobsOf(env.store, sessionId)).find((j) => j.state === "queued");
    expect(queued).toMatchObject({ kind: "follow-up", fromStep: "read", onlyFileIds: [fileB] });
  });

  it("refuses an added file with no ready page (VALIDATION_FAILED)", async () => {
    expect(codeOf(await start({ from: "read", onlyFileId: newFile() }))).toBe("VALIDATION_FAILED");
  });

  it("queues a rebuild with no page check, whether or not originals are held (BR2.2)", async () => {
    expect(codeOf(await start({ from: "bill-model" }))).toBe("OK");
    expect(stub.calls).toHaveLength(0);
  });

  it("sets photoPagesSeen when any page is a photo, and never clears it (BR2.2, BR6.2)", async () => {
    stub.pages.set(sessionId, pagesOf(fileA, 2, "image"));
    await start({ from: "read" });
    let view = await env.store.readSession(sessionId);
    expect(view.ok && view.value.processing?.photoPagesSeen).toBe(true);
    await env.store.claimNext("w1", 45_000);
    stub.pages.set(sessionId, pagesOf(fileA, 1, "pdf"));
    await start({ from: "read", onlyFileId: fileA });
    view = await env.store.readSession(sessionId);
    expect(view.ok && view.value.processing?.photoPagesSeen).toBe(true);
  });

  it("decides again on a changed revision: two starts at once give one job and JOB_RUNNING [S26]", async () => {
    const [a, b] = await Promise.all([start({ from: "read" }), start({ from: "read" })]);
    expect([codeOf(a), codeOf(b)].sort()).toEqual(["JOB_RUNNING", "OK"]);
    expect(await jobsOf(env.store, sessionId)).toHaveLength(1);
  });

  it("answers STORE_UNAVAILABLE when the revision changes on every try (BR2.8)", async () => {
    await start({ from: "read" });
    await env.store.claimNext("w1", 45_000);
    const store = env.store;
    const original = store.sessionStep.bind(store);
    // Every write finds the revision raised by another writer.
    jest.spyOn(store, "sessionStep").mockImplementation((sid, options, decide) =>
      original(sid, options, (view) => {
        store.bumpRevision(sid);
        return decide(view);
      }),
    );
    expect(codeOf(await start({ from: "checks" }))).toBe("STORE_UNAVAILABLE");
  });

  it("never logs the session or file ID; job.queued carries the job ID only (BR1.2)", async () => {
    const lines: string[] = [];
    setLogDestination({ write: (line: string) => void lines.push(line) });
    try {
      await start({ from: "read" });
    } finally {
      setLogDestination(undefined);
    }
    const all = lines.join("");
    expect(all).toContain('"event":"job.queued"');
    expect(all).not.toContain(sessionId);
    expect(all).not.toContain(fileA);
  });
});

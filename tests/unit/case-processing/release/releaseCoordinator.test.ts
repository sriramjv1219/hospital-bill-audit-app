// case-processing code-generation Step 24: releasing a job's originals once its reading ends
// (BR3.3; FR2.3; NFR8.3, NFR8.4; security-design section 5; Infrastructure Design R-14). The pages,
// files and results here are made-up IDs; no bill content exists.
import type { ErrorCode, Result } from "@/contracts/types/errors";
import type { FileId, PageId, SessionId } from "@/contracts/types/ids";
import type { PageToProcess, RecordReadResultsInput } from "@/contracts/types/interfaces/units";
import { defaultProcessingSettings } from "@/contracts/server/config/processingConfig";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import { setLogDestination } from "@/contracts/server/log/logger";
import { realSleep, systemClock } from "@/units/case-processing/boundary";
import { JobRun } from "@/units/case-processing/executor/jobRun";
import { cancel } from "@/units/case-processing/operations/cancel";
import { startJob } from "@/units/case-processing/operations/startJob";
import {
  markRelease,
  RELEASED,
  type ReleaseDeps,
  releaseOriginals,
} from "@/units/case-processing/release/releaseCoordinator";
import { InMemoryProcessingStore } from "@/units/case-processing/store/inMemoryStore";
import { registerCaseProcessingLogValues } from "@/units/case-processing/telemetry/logValues";
import { claim, newFile, newSession, pagesOf } from "../support";

interface Stubs {
  failRecord?: ErrorCode[];
  hangRelease?: boolean;
}

let logged: string[];
beforeEach(() => {
  jest.useFakeTimers();
  registerCaseProcessingLogValues();
  logged = [];
  setLogDestination({ write: (line: string) => void logged.push(line) });
});
afterEach(() => {
  setLogDestination(undefined);
  jest.useRealTimers();
});
const events = (name: string) => logged.filter((l) => l.includes(`"event":"${name}"`));

/** A claimed job over `files` (two pages each), with a stub document-intake that logs every call. */
async function setup(stubs: Stubs = {}, fileCount = 1) {
  const sessionId: SessionId = newSession();
  const files = Array.from({ length: fileCount }, () => newFile());
  const pages: PageToProcess[] = files.flatMap((file) => pagesOf(file, 2));
  const calls: string[] = [];
  const recorded: RecordReadResultsInput[] = [];
  const released: FileId[] = [];
  const failRecord = [...(stubs.failRecord ?? [])];
  const intake: ReleaseDeps["intake"] = {
    pagesToProcess: async (): Promise<Result<PageToProcess[]>> => {
      calls.push("pagesToProcess");
      return ok([...pages]);
    },
    recordReadResults: async (input) => {
      calls.push("recordReadResults");
      const code = failRecord.shift();
      if (code) return fail(code, "synthetic");
      recorded.push(input);
      return okVoid();
    },
    releaseOriginal: async (input) => {
      calls.push("releaseOriginal");
      if (stubs.hangRelease) await new Promise(() => undefined);
      released.push(input.fileId);
      return ok({ deleted: true as const });
    },
  };
  const store = new InMemoryProcessingStore({ clock: systemClock });
  const settings = defaultProcessingSettings("test");
  const deps: ReleaseDeps = { store, clock: systemClock, sleep: realSleep, settings, intake };
  const started = await startJob(
    { store, clock: systemClock, settings, intake },
    { sessionId, from: "read" },
  );
  if (!started.ok) throw new Error("the start was refused");
  calls.length = 0;
  const claimed = await claim(store);
  const run = new JobRun(deps, claimed);
  if (!(await run.write({ runFileIds: files }))) throw new Error("the run write was refused");
  return { sessionId, files, pages, calls, recorded, released, store, deps, run };
}

async function job(env: Awaited<ReturnType<typeof setup>>) {
  const view = await env.store.readSession(env.sessionId);
  if (!view.ok) throw new Error("no session");
  return view.value.jobs.find((j) => j.jobId === env.run.job.jobId)!;
}

describe("the release coordinator", () => {
  it("marks, records, then releases, in that order [S1]", async () => {
    const env = await setup();
    const done = await releaseOriginals(env.run, env.deps, "read-done");
    expect(done).toBe(true);
    expect(env.calls).toEqual([
      "pagesToProcess",
      "recordReadResults",
      "recordReadResults",
      "releaseOriginal",
    ]);
    const stored = await job(env);
    expect(stored).toMatchObject({ releaseMarker: true, recordedEnd: "read-done" });
    expect(env.released).toEqual(env.files);
  });

  it("writes the mark before any call to document-intake", async () => {
    const env = await setup();
    const marked = await markRelease(env.run, "timed-out");
    expect(marked).toBe(true);
    expect(env.calls).toHaveLength(0);
    expect(await job(env)).toMatchObject({ releaseMarker: true, recordedEnd: "timed-out" });
  });

  it("releases nothing when the mark is refused because the lease moved on", async () => {
    const env = await setup();
    await env.store.writeJob(env.run.job.jobId, env.run.token, { leaseToken: env.run.token + 1 });
    const done = await releaseOriginals(env.run, env.deps, "read-done");
    expect(done).toBe(false);
    expect(env.calls).toHaveLength(0);
    expect(env.released).toHaveLength(0);
  });

  it("records every unanswered page failed and counts it", async () => {
    const env = await setup();
    await releaseOriginals(env.run, env.deps, "timed-out", { pages: env.pages });
    expect(env.recorded.map((r) => r.readState)).toEqual(["failed", "failed"]);
    const stored = await job(env);
    expect(stored.failedPages).toBe(2);
    expect([...stored.pagesAnswered].sort()).toEqual(env.pages.map((p) => p.pageId).sort());
  });

  it("leaves answered pages alone and records only the rest", async () => {
    const env = await setup();
    const answered = env.pages[0]!.pageId;
    await env.run.write({ pagesAnswered: [answered] });
    await releaseOriginals(env.run, env.deps, "timed-out", { pages: env.pages });
    expect(env.recorded.map((r) => r.pageId)).toEqual([env.pages[1]!.pageId]);
    expect((await job(env)).failedPages).toBe(1);
  });

  it("uses the pages the read step hands over without asking again", async () => {
    const env = await setup();
    await releaseOriginals(env.run, env.deps, "read-done", { pages: env.pages });
    expect(env.calls).not.toContain("pagesToProcess");
  });

  it("asks for the pages on a takeover and keeps only the run's files", async () => {
    const env = await setup({}, 2);
    await env.run.write({ runFileIds: [env.files[0]!] });
    await releaseOriginals(env.run, env.deps, "interrupted");
    expect(env.calls[0]).toBe("pagesToProcess");
    const recordedFiles = new Set(
      env.recorded.map((r) => env.pages.find((p) => p.pageId === r.pageId)!.fileId),
    );
    expect([...recordedFiles]).toEqual([env.files[0]]);
    expect(env.released).toEqual([env.files[0]]);
  });

  it("still releases every file when the page list cannot be fetched", async () => {
    const env = await setup({}, 2);
    env.deps.intake.pagesToProcess = async () => fail("STORE_UNAVAILABLE", "synthetic");
    const done = await releaseOriginals(env.run, env.deps, "failed:STEP_FAILED");
    expect(done).toBe(true);
    expect(env.recorded).toHaveLength(0);
    expect([...env.released].sort()).toEqual([...env.files].sort());
  });

  it("retries a result document-intake refused once, then releases the file (NFR8.4)", async () => {
    const env = await setup({ failRecord: ["STORE_UNAVAILABLE"] });
    const unrecorded: RecordReadResultsInput[] = env.pages.map((p) => ({
      sessionId: env.sessionId,
      pageId: p.pageId,
      readState: "failed",
    }));
    await env.run.write({
      pagesAnswered: env.pages.map((p) => p.pageId),
      failedPages: 2,
    });
    // The first retry is refused again: the page stays counted failed and the file is released.
    await releaseOriginals(env.run, env.deps, "read-done", { pages: env.pages, unrecorded });
    expect(env.calls.filter((c) => c === "recordReadResults")).toHaveLength(2);
    expect(env.recorded).toHaveLength(1);
    expect(env.released).toEqual(env.files);
    expect((await job(env)).failedPages).toBe(2);
  });

  it("releases every file of the run whatever happened to their pages", async () => {
    const env = await setup({}, 3);
    await releaseOriginals(env.run, env.deps, "failed:INTERNAL", { pages: env.pages });
    expect([...env.released].sort()).toEqual([...env.files].sort());
    expect(events("original.released")).toHaveLength(3);
  });

  it("logs a refused release with its code only and releases the other files", async () => {
    const env = await setup({}, 2);
    const [a, b] = env.files as [FileId, FileId];
    env.deps.intake.releaseOriginal = async (input) => {
      env.calls.push("releaseOriginal");
      if (input.fileId === a) return fail("STORE_UNAVAILABLE", "synthetic");
      env.released.push(input.fileId);
      return ok({ deleted: true as const });
    };
    const done = await releaseOriginals(env.run, env.deps, "read-done", { pages: env.pages });
    expect(done).toBe(true);
    expect(env.released).toEqual([b]);
    const failed = events("job.step-failed");
    expect(failed).toHaveLength(1);
    expect(failed[0]).toContain('"code":"STORE_UNAVAILABLE"');
    expect(failed[0]).toContain('"step":"release-original"');
    expect(failed[0]).not.toContain(a);
  });

  it("gives up on a hung release at the release limit and logs it", async () => {
    const env = await setup({ hangRelease: true });
    const pending = releaseOriginals(env.run, env.deps, "read-done", { pages: env.pages });
    await jest.advanceTimersByTimeAsync(env.deps.settings.durations.releaseTaskLimit + 1);
    await expect(pending).resolves.toBe(true);
    expect(env.released).toHaveLength(0);
    expect(events("job.step-failed")[0]).toContain('"code":"SERVICE_UNAVAILABLE"');
  });

  it("stops before releasing when the lease is lost while recording", async () => {
    const env = await setup();
    env.deps.intake.recordReadResults = async () => {
      await env.store.writeJob(env.run.job.jobId, env.run.token, {
        leaseToken: env.run.token + 1,
      });
      return okVoid();
    };
    const done = await releaseOriginals(env.run, env.deps, "timed-out", { pages: env.pages });
    expect(done).toBe(false);
    expect(env.released).toHaveLength(0);
  });

  it("logs no session, file or page ID", async () => {
    const env = await setup({}, 2);
    await releaseOriginals(env.run, env.deps, "read-done", { pages: env.pages });
    const text = logged.join("\n");
    expect(text).not.toContain(env.sessionId);
    for (const file of env.files) expect(text).not.toContain(file);
    for (const page of env.pages) expect(text).not.toContain(page.pageId as PageId);
  });

  it("leaves the end write to the caller with the RELEASED fields", async () => {
    const env = await setup();
    await releaseOriginals(env.run, env.deps, "read-done", { pages: env.pages });
    expect((await job(env)).originalsReleased).toBe(false);
    expect(RELEASED).toEqual({ originalsReleased: true, releaseMarker: false, recordedEnd: null });
    expect(Object.isFrozen(RELEASED)).toBe(true);
    expect(await env.run.write(RELEASED)).toBe(true);
    expect(await job(env)).toMatchObject({ originalsReleased: true, releaseMarker: false });
  });

  it("is safe to run again after a takeover: document-intake answers by current state", async () => {
    const env = await setup();
    await releaseOriginals(env.run, env.deps, "read-done", { pages: env.pages });
    const again = await releaseOriginals(env.run, env.deps, "interrupted", { pages: env.pages });
    expect(again).toBe(true);
    // Every page was answered the first time, so the second run records nothing new.
    expect(env.recorded).toHaveLength(2);
    expect(env.released).toEqual([env.files[0], env.files[0]]);
  });

  it("is not used on cancellation: a cancelled job's run makes no release calls", async () => {
    const env = await setup();
    const cancelled = await cancel(
      {
        store: env.store,
        clock: systemClock,
        settings: env.deps.settings,
      },
      env.sessionId,
    );
    expect(cancelled.ok).toBe(true);
    expect((await job(env)).stopRequested).toBe(true);
    // The executor sees stopRequested and ends cancelled; the session's deletion removes originals.
    expect(env.calls).toHaveLength(0);
    expect(env.released).toHaveLength(0);
  });
});

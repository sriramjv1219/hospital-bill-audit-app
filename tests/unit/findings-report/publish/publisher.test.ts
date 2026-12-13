// The RevisionPublisher's attempt rules with a fake store (findings-report plan Step 16;
// security-design sections 10 and 16; R-01, R-02, R-10, R-11).
import type { SessionId } from "@/contracts/types/ids";
import type { RunPurpose } from "@/contracts/types/shapes";
import { ok } from "@/contracts/server/errors/result";
import { clearLogValueValidators, registerLogValueValidator } from "@/contracts/server/log/logger";
import { BUILD_DEADLINE_MS } from "@/units/findings-report/publish/deadline";
import {
  RevisionPublisher,
  type BuildFindingsRequest,
  type TimelinesReader,
} from "@/units/findings-report/publish/revisionPublisher";
import { revisionOf } from "@/units/findings-report/store/keys";
import { registerFindingsReportLabels } from "@/units/findings-report/telemetry/labels";
import { crn, sid } from "@/tests/fixtures/synthetic/findings-report/builders";
import { ALL_TIMELINES, s1Gloves } from "@/tests/fixtures/synthetic/findings-report/scenarios";
import { captureLogs, type CapturedLogs } from "@/tests/unit/contracts/harness/logCapture";
import { FakeClock, FakeStore } from "@/tests/unit/findings-report/publish/fakeStore";

const SESSION: SessionId = sid("publisher");
const timelines: TimelinesReader = async () => ok(ALL_TIMELINES);

let clock: FakeClock;
let logs: CapturedLogs;

beforeAll(() => {
  registerFindingsReportLabels();
  registerLogValueValidator("bill-analysis", "checkId", (v) => /^chk_[a-z]{2,3}-\d{2}$/.test(v));
});
afterAll(() => clearLogValueValidators());
beforeEach(() => {
  clock = new FakeClock();
  logs = captureLogs();
});
afterEach(() => {
  clock.stop();
  logs.stop();
});

function request(run: number | string = 1, purpose: RunPurpose = "full"): BuildFindingsRequest {
  const s = s1Gloves();
  return {
    sessionId: SESSION,
    run: { checkRunId: crn(run), purpose, ruleLibraryVersion: s.snapshot.ruleLibraryVersion },
    outcomes: s.outcomes,
    snapshot: s.snapshot,
    billDetails: s.details,
  };
}

function setUp(seed?: number, reader: TimelinesReader = timelines) {
  const store = new FakeStore(clock, seed === undefined ? {} : { seed });
  return { store, publisher: new RevisionPublisher({ store, timelines: reader, clock }) };
}

async function fullBuild(publisher: RevisionPublisher, req: BuildFindingsRequest) {
  const findings = await publisher.buildFindings(req);
  if (!findings.ok) return findings;
  return publisher.buildReport({
    sessionId: req.sessionId,
    checkRunId: req.run.checkRunId,
    revision: findings.value.revision,
    snapshot: req.snapshot,
  });
}

/** The revision numbers the session's stored documents belong to. */
async function revisionsIn(store: FakeStore): Promise<number[]> {
  const keys = await store.inner.listSession(SESSION);
  if (!keys.ok) throw new Error("list failed");
  return [
    ...new Set(keys.value.map(revisionOf).filter((n): n is number => n !== undefined)),
  ].sort();
}

async function current(store: FakeStore): Promise<number | undefined> {
  const pointer = await store.inner.readPointer(SESSION);
  return pointer.ok ? pointer.value?.current : undefined;
}

describe("a build on a healthy store", () => {
  it("opens revision 1, publishes it and leaves only it, with the completed event", async () => {
    const { store, publisher } = setUp();
    const findings = await publisher.buildFindings(request());
    expect(findings.ok && findings.value).toMatchObject({ revision: 1 });
    expect(findings.ok && findings.value.findingIds).toHaveLength(1);
    const report = await publisher.buildReport({
      sessionId: SESSION,
      checkRunId: crn(1),
      revision: 1,
      snapshot: request().snapshot,
    });
    expect(report.ok && report.value.revision).toBe(1);
    expect(await current(store)).toBe(1);
    const header = await store.inner.readHeader(SESSION, 1);
    if (!header.ok) throw new Error("no header");
    expect(header.value.state).toBe("complete");
    expect(Date.parse(header.value.deadlineAt) - Date.parse(header.value.startedAt)).toBe(
      BUILD_DEADLINE_MS,
    );
    const done = logs.lines().find((l) => l.event === "report-build-completed")!;
    expect(done).toMatchObject({ lineCount: 12, findingCount: 1, withheldCount: 0 });
    expect(typeof done.durationMs).toBe("number");
  });

  it("writes the chunks before the header, and the ladder from the timelines", async () => {
    const { store, publisher } = setUp();
    await fullBuild(publisher, request());
    // All eight parts are written before the header; buildReport then rewrites the report head.
    const headerAt = store.log.indexOf("writeHeader");
    expect(store.log.slice(0, headerAt).filter((m) => m === "writeChunk")).toHaveLength(8);
    expect(store.log.slice(headerAt + 1).filter((m) => m === "writeChunk")).toHaveLength(1);
    const header = await store.inner.readHeader(SESSION, 1);
    const chunks = header.ok ? await store.inner.readChunks(SESSION, header.value) : undefined;
    const head = chunks?.ok ? chunks.value.find((c) => c.part === "report-head") : undefined;
    expect(head?.part === "report-head" && head.items[0].ladder).toHaveLength(6);
  });

  it("refuses a bad input before touching the store (BR1.4)", async () => {
    const { store, publisher } = setUp();
    const req = request();
    const bad = await publisher.buildFindings({
      ...req,
      run: { ...req.run, ruleLibraryVersion: "0.2000-01-01" },
    });
    expect(!bad.ok && bad.error.code).toBe("VALIDATION_FAILED");
    expect(store.log).toEqual([]);
  });

  it("retries a store call after 100 ms when it fails as unavailable, not when INTERNAL", async () => {
    const { store, publisher } = setUp();
    store.faults((m, n) =>
      m === "readPointer" && n === 1 ? { kind: "fail", code: "STORE_UNAVAILABLE" } : undefined,
    );
    const start = clock.now();
    expect((await publisher.buildFindings(request())).ok).toBe(true);
    expect(clock.now() - start).toBeGreaterThanOrEqual(100);
    const other = setUp();
    other.store.faults((m) =>
      m === "readPointer" ? { kind: "fail", code: "INTERNAL" } : undefined,
    );
    const failed = await other.publisher.buildFindings(request());
    expect(!failed.ok && failed.error.code).toBe("INTERNAL");
    expect(other.store.log.filter((m) => m === "readPointer")).toHaveLength(1);
  });
});

describe("a dead store and the 50 s deadline", () => {
  it("fails before 50 s, publishes nothing and keeps the earlier revision served", async () => {
    const { store, publisher } = setUp();
    expect((await fullBuild(publisher, request(1))).ok).toBe(true);
    store.die();
    const start = clock.now();
    const second = await publisher.buildFindings(request(2));
    expect(!second.ok && second.error.code).toBe("STORE_UNAVAILABLE");
    expect(clock.now() - start).toBeLessThan(BUILD_DEADLINE_MS);
    store.heal();
    expect(await current(store)).toBe(1);
    const failedEvent = logs.lines().find((l) => l.event === "report-build-failed")!;
    expect(failedEvent).toMatchObject({ code: "STORE_UNAVAILABLE", lineCount: 12 });
  });

  it("fails before 50 s when the store dies mid-write, and cleans up its own revision", async () => {
    const { store, publisher } = setUp();
    expect((await fullBuild(publisher, request(1))).ok).toBe(true);
    store.faults((m) => (m === "writeChunk" ? { kind: "hang" } : undefined));
    const start = clock.now();
    const second = await publisher.buildFindings(request(2));
    expect(second.ok).toBe(false);
    expect(clock.now() - start).toBeLessThan(BUILD_DEADLINE_MS);
    store.heal();
    expect(await current(store)).toBe(1);
    expect(await revisionsIn(store)).toEqual([1]);
  });

  it("fails INTERNAL when the deadline passed before buildReport, and keeps the earlier revision", async () => {
    const { store, publisher } = setUp();
    expect((await fullBuild(publisher, request(1))).ok).toBe(true);
    const findings = await publisher.buildFindings(request(2));
    expect(findings.ok).toBe(true);
    clock.advance(BUILD_DEADLINE_MS + 1);
    const report = await publisher.buildReport({
      sessionId: SESSION,
      checkRunId: crn(2),
      revision: 2,
      snapshot: request().snapshot,
    });
    expect(!report.ok && report.error.code).toBe("INTERNAL");
    expect(await current(store)).toBe(1);
    expect(await revisionsIn(store)).toEqual([1]);
  });

  it("returns STORE_UNAVAILABLE when the timelines cannot be read, keeping the earlier revision", async () => {
    let calls = 0;
    const flaky: TimelinesReader = async () => {
      calls += 1;
      return calls === 1
        ? ok(ALL_TIMELINES)
        : { ok: false, error: { code: "STORE_UNAVAILABLE", reason: "down" } };
    };
    const { store, publisher } = setUp(undefined, flaky);
    expect((await fullBuild(publisher, request(1))).ok).toBe(true);
    const second = await fullBuild(publisher, request(2));
    expect(!second.ok && second.error.code).toBe("STORE_UNAVAILABLE");
    expect(await current(store)).toBe(1);
    expect(await revisionsIn(store)).toEqual([1]);
  });
});

describe("two builds starting at once (R-01)", () => {
  it.each([1, 7, 42, 2026])(
    "get different numbers and only the later publishes (seed %i)",
    async (seed) => {
      const { store, publisher } = setUp(seed);
      const [a, b] = await Promise.all([
        publisher.buildFindings(request("a")),
        publisher.buildFindings(request("b")),
      ]);
      const opened = [a, b].map((r, i) => ({ r, run: i === 0 ? "a" : "b" }));
      const revisions = await store.inner.readPointer(SESSION);
      expect(revisions.ok && revisions.value?.latestStarted).toBe(2);
      const reports = await Promise.all(
        opened.map(({ r, run }) =>
          r.ok
            ? publisher.buildReport({
                sessionId: SESSION,
                checkRunId: crn(run),
                revision: r.value.revision,
                snapshot: request().snapshot,
              })
            : Promise.resolve(r),
        ),
      );
      const published = reports.filter((r) => r.ok);
      expect(published).toHaveLength(1);
      expect(published[0].ok && published[0].value.revision).toBe(2);
      for (const r of reports.filter((x) => !x.ok))
        expect(!r.ok && r.error.code).toBe("VALIDATION_FAILED");
      expect(await current(store)).toBe(2);
      expect(await revisionsIn(store)).toEqual([2]);
    },
  );
});

describe("a step timeout with a retry while the first build writes", () => {
  it("serves only the retry's revision and refuses the first build's later writes", async () => {
    const { store, publisher } = setUp();
    let retried = false;
    store.before = async (method) => {
      if (method === "writeChunk" && !retried) {
        retried = true;
        // Hold the fake clock still while the retry runs: its finding IDs await `crypto.subtle`
        // (a real macrotask), and under load the clock's idle loop could otherwise fire the first
        // build's call timers and move time past both builds' shared 50 s deadline.
        clock.busy += 1;
        try {
          expect((await fullBuild(publisher, request("retry"))).ok).toBe(true);
        } finally {
          clock.busy -= 1;
        }
      }
    };
    const first = await publisher.buildFindings(request("first"));
    expect(!first.ok && first.error.code).toBe("VALIDATION_FAILED");
    const late = await publisher.buildReport({
      sessionId: SESSION,
      checkRunId: crn("first"),
      revision: 1,
      snapshot: request().snapshot,
    });
    expect(!late.ok && late.error.code).toBe("VALIDATION_FAILED");
    expect(await current(store)).toBe(2);
    expect(await revisionsIn(store)).toEqual([2]);
  });
});

describe("a retry sharing the first build's checkRunId (R-10)", () => {
  it("the late buildReport(n) never touches n + 1, and the retry publishes n + 1", async () => {
    const { store, publisher } = setUp();
    const first = await publisher.buildFindings(request("same"));
    const retry = await publisher.buildFindings(request("same"));
    expect(first.ok && retry.ok && [first.value.revision, retry.value.revision]).toEqual([1, 2]);
    const late = await publisher.buildReport({
      sessionId: SESSION,
      checkRunId: crn("same"),
      revision: 1,
      snapshot: request().snapshot,
    });
    expect(!late.ok && late.error.code).toBe("VALIDATION_FAILED");
    const header2 = await store.inner.readHeader(SESSION, 2);
    expect(header2.ok && header2.value.state).toBe("building");
    const report = await publisher.buildReport({
      sessionId: SESSION,
      checkRunId: crn("same"),
      revision: 2,
      snapshot: request().snapshot,
    });
    expect(report.ok && report.value.revision).toBe(2);
  });

  it("still refuses n when the sweep failed and n's header is there, and cleans n up", async () => {
    const { store, publisher } = setUp();
    store.faults((m) => (m === "sweepAtOpen" ? { kind: "fail", code: "INTERNAL" } : undefined));
    await publisher.buildFindings(request("same"));
    await publisher.buildFindings(request("same"));
    store.heal();
    expect(await revisionsIn(store)).toEqual([1, 2]);
    const late = await publisher.buildReport({
      sessionId: SESSION,
      checkRunId: crn("same"),
      revision: 1,
      snapshot: request().snapshot,
    });
    expect(!late.ok && late.error.code).toBe("VALIDATION_FAILED");
    expect(logs.lines().filter((l) => l.event === "report-publish-refused")).toEqual([
      expect.objectContaining({ revision: 1 }),
    ]);
    expect(
      Object.keys(logs.lines().find((l) => l.event === "report-publish-refused")!).sort(),
    ).toEqual(["event", "level", "revision", "time"]);
    expect(await revisionsIn(store)).toEqual([2]);
    const header2 = await store.inner.readHeader(SESSION, 2);
    expect(header2.ok && header2.value.state).toBe("building");
  });
});

describe("a late first-look build", () => {
  it("never replaces the first look of the later published run", async () => {
    const { store, publisher } = setUp();
    const early = await publisher.buildFindings(request("early", "first-look"));
    expect((await fullBuild(publisher, request("later", "first-look"))).ok).toBe(true);
    const late = await publisher.buildReport({
      sessionId: SESSION,
      checkRunId: crn("early"),
      revision: early.ok ? early.value.revision : 1,
      snapshot: request().snapshot,
    });
    expect(late.ok).toBe(false);
    const look = await store.inner.readFirstLook(SESSION);
    expect(look.ok && look.value?.checkRunId).toBe(crn("later"));
    expect(look.ok && look.value?.count).toBe(1);
  });

  it("a full run never writes the first look", async () => {
    const { store, publisher } = setUp();
    expect((await fullBuild(publisher, request("full"))).ok).toBe(true);
    const look = await store.inner.readFirstLook(SESSION);
    expect(look.ok && look.value).toBeUndefined();
  });
});

describe("clean-up while a third build opens", () => {
  it("never touches the third build's revision", async () => {
    const { store, publisher } = setUp();
    expect((await fullBuild(publisher, request(1))).ok).toBe(true);
    let third: Awaited<ReturnType<RevisionPublisher["buildFindings"]>> | undefined;
    let thirdStarted = false;
    store.before = async (method) => {
      if (method !== "deleteRevisionsBelow" || thirdStarted) return;
      // Start the third build once only, and hold the fake clock while it runs. Otherwise, on a
      // slow machine, the clock moves on, build 2's clean-up call times out, and its retry would
      // start a second third build that races the first (seen once in CI).
      thirdStarted = true;
      clock.busy += 1;
      try {
        third = await publisher.buildFindings(request(3));
      } finally {
        clock.busy -= 1;
      }
    };
    expect((await fullBuild(publisher, request(2))).ok).toBe(true);
    // The third build opens above build 2's revision; the exact number depends on timing.
    expect(third?.ok).toBe(true);
    if (!third?.ok) return;
    const revision3 = third.value.revision;
    expect(revision3).toBeGreaterThan(2);
    const header3 = await store.inner.readHeader(SESSION, revision3);
    expect(header3.ok && header3.value.state).toBe("building");
    store.before = async () => {};
    const report3 = await publisher.buildReport({
      sessionId: SESSION,
      checkRunId: crn(3),
      revision: revision3,
      snapshot: request().snapshot,
    });
    expect(report3.ok).toBe(true);
    expect(await revisionsIn(store)).toEqual([revision3]);
  });
});

describe("the sweep at open (R-11, refinement 5)", () => {
  it("removes a crashed build above the current revision when the next build opens", async () => {
    const { store, publisher } = setUp();
    expect((await fullBuild(publisher, request(1))).ok).toBe(true);
    // A worker opens revision 2, writes part of it and stops.
    const opened = await store.inner.openRevision(
      SESSION,
      1,
      "rep_0000000000000000000001" as never,
    );
    expect(opened.ok).toBe(true);
    await store.inner.writeChunk(SESSION, 2, "findings", 0, {
      schemaVersion: 1,
      part: "findings",
      items: [],
    });
    expect(await revisionsIn(store)).toEqual([1, 2]);
    const next = await publisher.buildFindings(request(3));
    expect(next.ok && next.value.revision).toBe(3);
    expect(await revisionsIn(store)).toEqual([1, 3]);
    const report = await publisher.buildReport({
      sessionId: SESSION,
      checkRunId: crn(3),
      revision: 3,
      snapshot: request().snapshot,
    });
    expect(report.ok).toBe(true);
    expect(await revisionsIn(store)).toEqual([3]);
  });
});

describe("buildReport names exactly one revision (R-10)", () => {
  it("refuses a missing revision, another run's, a finished one and another rule version", async () => {
    const { store, publisher } = setUp();
    const snapshot = request().snapshot;
    const missing = await publisher.buildReport({
      sessionId: SESSION,
      checkRunId: crn(1),
      revision: 9,
      snapshot,
    });
    expect(!missing.ok && missing.error.code).toBe("VALIDATION_FAILED");
    await publisher.buildFindings(request(1));
    const other = await publisher.buildReport({
      sessionId: SESSION,
      checkRunId: crn(2),
      revision: 1,
      snapshot,
    });
    expect(!other.ok && other.error.code).toBe("VALIDATION_FAILED");
    expect(await revisionsIn(store)).toEqual([1]);
    const wrongRules = await publisher.buildReport({
      sessionId: SESSION,
      checkRunId: crn(1),
      revision: 1,
      snapshot: { ...snapshot, ruleLibraryVersion: "9.2026-12-31" },
    });
    expect(!wrongRules.ok && wrongRules.error.code).toBe("VALIDATION_FAILED");
    expect((await fullBuild(publisher, request(2))).ok).toBe(true);
    const again = await publisher.buildReport({
      sessionId: SESSION,
      checkRunId: crn(2),
      revision: 2,
      snapshot,
    });
    expect(!again.ok && again.error.code).toBe("VALIDATION_FAILED");
    expect(await current(store)).toBe(2);
  });
});

describe("refusal codes after the closed-session marker (BR1.6)", () => {
  it("gives SESSION_INVALID to a publish and to a new build", async () => {
    const { store, publisher } = setUp();
    const findings = await publisher.buildFindings(request(1));
    expect(findings.ok).toBe(true);
    await store.inner.closeSession(SESSION);
    const report = await publisher.buildReport({
      sessionId: SESSION,
      checkRunId: crn(1),
      revision: 1,
      snapshot: request().snapshot,
    });
    expect(!report.ok && report.error.code).toBe("SESSION_INVALID");
    const next = await publisher.buildFindings(request(2));
    expect(!next.ok && next.error.code).toBe("SESSION_INVALID");
    expect(await current(store)).toBeUndefined();
  });
});

describe("exits that skipped clean-up or logging (code review R-04)", () => {
  it("(a) deletes its own revision when buildReport cannot read the header", async () => {
    const { store, publisher } = setUp();
    expect((await fullBuild(publisher, request(1))).ok).toBe(true);
    const findings = await publisher.buildFindings(request(2));
    expect(findings.ok && findings.value.revision).toBe(2);
    expect(await revisionsIn(store)).toEqual([1, 2]);
    store.faults((m) => (m === "readHeader" ? { kind: "fail", code: "INTERNAL" } : undefined));
    const report = await publisher.buildReport({
      sessionId: SESSION,
      checkRunId: crn(2),
      revision: 2,
      snapshot: request().snapshot,
    });
    expect(!report.ok && report.error.code).toBe("INTERNAL");
    expect(store.log.filter((m) => m === "deleteRevision")).toHaveLength(1);
    // The served revision stays; only the build's own revision is gone.
    expect(await revisionsIn(store)).toEqual([1]);
    expect(await current(store)).toBe(1);
    expect(logs.lines().find((l) => l.event === "report-build-failed")).toMatchObject({
      code: "INTERNAL",
    });
  });

  it("(a) logs store.call.failed when that clean-up also fails, and never deletes the current revision", async () => {
    const { store, publisher } = setUp();
    expect((await fullBuild(publisher, request(1))).ok).toBe(true);
    store.faults((m) =>
      m === "readHeader" || m === "deleteRevision" ? { kind: "fail", code: "INTERNAL" } : undefined,
    );
    // A caller naming the served revision while the store fails: the clean-up is tried and refused.
    const report = await publisher.buildReport({
      sessionId: SESSION,
      checkRunId: crn(1),
      revision: 1,
      snapshot: request().snapshot,
    });
    expect(report.ok).toBe(false);
    expect(logs.lines().filter((l) => l.event === "store.call.failed")).toEqual([
      expect.objectContaining({ step: "report", revision: 1, code: "INTERNAL" }),
    ]);
    store.heal();
    expect(await current(store)).toBe(1);
    expect(await revisionsIn(store)).toEqual([1]);
  });

  it("(a) tries no clean-up for a revision that does not exist", async () => {
    const { store, publisher } = setUp();
    const report = await publisher.buildReport({
      sessionId: SESSION,
      checkRunId: crn(9),
      revision: 9,
      snapshot: request().snapshot,
    });
    expect(!report.ok && report.error.code).toBe("VALIDATION_FAILED");
    expect(store.log).not.toContain("deleteRevision");
  });

  it("(b) logs a failed sweep at open with codes only, and the build still publishes", async () => {
    const { store, publisher } = setUp();
    store.faults((m) => (m === "sweepAtOpen" ? { kind: "fail", code: "INTERNAL" } : undefined));
    const report = await fullBuild(publisher, request(1));
    expect(report.ok && report.value.revision).toBe(1);
    const failed = logs.lines().filter((l) => l.event === "store.call.failed");
    expect(failed).toEqual([
      expect.objectContaining({ step: "report", revision: 1, code: "INTERNAL" }),
    ]);
    // Only labels, codes and numbers: no bill content.
    expect(Object.keys(failed[0]).sort()).toEqual([
      "code",
      "event",
      "level",
      "revision",
      "step",
      "time",
    ]);
    expect(JSON.stringify(failed)).not.toContain("GLOVES");
  });
});

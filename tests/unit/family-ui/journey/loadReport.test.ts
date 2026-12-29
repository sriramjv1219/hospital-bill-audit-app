// family-ui code generation Step 26 (W16 step 1; BR5.6, BR6.10; security design section 11): the
// report loader and progress read against a fake API. Synthetic values only.
import {
  loadReport,
  readProgress,
  retryAfterGeneral,
  whereCheckStands,
} from "@/units/family-ui/journey/loadReport";
import { LoaderHarness, progress, report } from "./loaderHarness";

describe("readProgress", () => {
  it("stores the job and starts the estimate the first time the job runs (happy path)", async () => {
    const h = new LoaderHarness().on("GET /api/progress", { value: progress() });
    expect(await readProgress(h.deps())).toEqual({ kind: "progress", progress: progress() });
    expect(h.state.job).toEqual(progress());
    expect(h.state.estimateStart).toBe(1_000);
    await readProgress(h.deps({ now: () => 9_000 }));
    expect(h.state.estimateStart).toBe(1_000);
  });

  it("does not start the estimate for a finished job", async () => {
    const h = new LoaderHarness().on("GET /api/progress", {
      value: progress({ jobState: "completed" }),
    });
    await readProgress(h.deps());
    expect(h.state.estimateStart).toBeUndefined();
  });

  it.each([
    ["RATE_LIMITED", 429, { kind: "rate-limited" }],
    ["NOT_FOUND", 404, { kind: "not-found" }],
    ["NETWORK", undefined, { kind: "failed", code: "NETWORK" }],
  ] as const)("answers %s as %j", async (error, status, expected) => {
    const h = new LoaderHarness().on("GET /api/progress", { error, ...(status ? { status } : {}) });
    expect(await readProgress(h.deps())).toEqual(expected);
  });
});

describe("loadReport", () => {
  it("stores a full report (happy path)", async () => {
    const h = new LoaderHarness().on("GET /api/report", { value: report(2) });
    expect(await loadReport(h.deps())).toEqual({ kind: "report" });
    expect(h.state.report?.revision).toBe(2);
  });

  it("works out the change notice only for a greater full revision", async () => {
    const h = new LoaderHarness({ report: report(2) }).on("GET /api/report", { value: report(3) });
    const changeNotice = jest.fn(() => "Your report was updated.");
    await loadReport(h.deps({ changeNotice }));
    expect(changeNotice).toHaveBeenCalledTimes(1);
    expect(h.actions.find((a) => a.type === "report")).toMatchObject({
      notice: "Your report was updated.",
    });
  });

  it("takes the same revision read again as a refresh: no notice, nothing moved to previous", async () => {
    const shownReport = report(2);
    const again = { ...report(2), marks: "will-ask" } as unknown as typeof shownReport;
    const h = new LoaderHarness({ report: shownReport }).on("GET /api/report", { value: again });
    const changeNotice = jest.fn(() => "Your report was updated.");
    expect(await loadReport(h.deps({ changeNotice }))).toEqual({ kind: "report" });
    expect(changeNotice).not.toHaveBeenCalled();
    expect(h.actions.map((a) => a.type)).toContain("report-refresh");
    expect(h.state.report).toBe(again);
    expect(h.state.previous).toBeUndefined();
  });

  it("never keeps a first-look answer and waits while the job runs", async () => {
    const h = new LoaderHarness()
      .on("GET /api/report", { value: report(1, "first-look") })
      .on("GET /api/progress", { value: progress() });
    expect(await loadReport(h.deps())).toEqual({ kind: "waiting" });
    expect(h.state.report).toBeUndefined();
    expect(h.state.waiting).toBe("still-checking");
  });

  it("marks the wait 'updating' when a report is already held", async () => {
    const h = new LoaderHarness({ report: report(1) })
      .on("GET /api/report", { error: "JOB_RUNNING", status: 409 })
      .on("GET /api/progress", { value: progress({ jobState: "queued" }) });
    expect(await loadReport(h.deps())).toEqual({ kind: "waiting" });
    expect(h.state.waiting).toBe("updating");
  });

  it.each(["failed", "timed-out"] as const)(
    "answers a %s job as the long wait",
    async (jobState) => {
      const h = new LoaderHarness()
        .on("GET /api/report", { error: "JOB_RUNNING", status: 409 })
        .on("GET /api/progress", { value: progress({ jobState }) });
      expect(await loadReport(h.deps())).toEqual({ kind: "long-wait", jobState });
    },
  );

  it("reads the report once more on reportReady, and only once", async () => {
    const h = new LoaderHarness()
      .on("GET /api/report", { value: report(1, "first-look") })
      .on("GET /api/progress", { value: progress({ jobState: "completed", reportReady: true }) });
    expect(await loadReport(h.deps())).toEqual({ kind: "general", retry: true });
    expect(h.sent.filter((s) => s === "GET /api/report")).toHaveLength(2);
  });

  it("asks for the details before the case is submitted, and the general message after", async () => {
    const before = new LoaderHarness()
      .on("GET /api/report", { value: report(1, "first-look") })
      .on("GET /api/progress", { value: progress({ jobState: "completed" }) });
    expect(await loadReport(before.deps())).toEqual({ kind: "details-needed" });
    expect(before.state.detailsNeeded).toBe(true);

    const after = new LoaderHarness({ caseSubmitted: true })
      .on("GET /api/report", { value: report(1, "first-look") })
      .on("GET /api/progress", { value: progress({ jobState: "completed" }) });
    expect(await loadReport(after.deps())).toEqual({ kind: "general", retry: true });
  });

  it("reads the session status for a cancelled job and offers no retry", async () => {
    const h = new LoaderHarness()
      .on("GET /api/report", { error: "JOB_RUNNING", status: 409 })
      .on("GET /api/progress", { value: progress({ jobState: "cancelled" }) });
    expect(await loadReport(h.deps())).toEqual({ kind: "general", retry: false });
    expect(h.sent).toContain("GET /api/session/status");
  });

  it("routes a gate refusal to /consent and other failures to an error", async () => {
    const gate = new LoaderHarness().on("GET /api/report", {
      error: "GATE_NOT_PASSED",
      status: 403,
    });
    expect(await loadReport(gate.deps())).toEqual({ kind: "route", to: "/consent" });
    const down = new LoaderHarness().on("GET /api/report", { error: "NETWORK" });
    expect(await loadReport(down.deps())).toEqual({ kind: "error", code: "NETWORK" });
  });

  it("after a first look with no job routes to /upload, and a failed read is an error", async () => {
    const none = new LoaderHarness()
      .on("GET /api/report", { error: "JOB_RUNNING", status: 409 })
      .on("GET /api/progress", { error: "NOT_FOUND", status: 404 });
    expect(await loadReport(none.deps())).toEqual({ kind: "route", to: "/upload" });
    const limited = new LoaderHarness()
      .on("GET /api/report", { error: "JOB_RUNNING", status: 409 })
      .on("GET /api/progress", { error: "RATE_LIMITED", status: 429 });
    expect(await loadReport(limited.deps())).toEqual({ kind: "error", code: "RATE_LIMITED" });
  });
});

describe("whereCheckStands (BR5.6)", () => {
  it("routes a 404 report to /upload when there is no job", async () => {
    const h = new LoaderHarness().on("GET /api/report", { error: "NOT_FOUND", status: 404 });
    expect(await loadReport(h.deps())).toEqual({ kind: "route", to: "/upload" });
  });

  it("routes a completed job without a report to /confirm", async () => {
    const h = new LoaderHarness().on("GET /api/progress", {
      value: progress({ jobState: "completed" }),
    });
    expect(await whereCheckStands(h.deps())).toEqual({ kind: "route", to: "/confirm" });
  });

  it("routes a gate refusal to /consent, and other failures to an error", async () => {
    const gate = new LoaderHarness().on("GET /api/progress", {
      error: "GATE_NOT_PASSED",
      status: 403,
    });
    expect(await whereCheckStands(gate.deps())).toEqual({ kind: "route", to: "/consent" });
    const down = new LoaderHarness().on("GET /api/progress", { error: "TIMEOUT" });
    expect(await whereCheckStands(down.deps())).toEqual({ kind: "error", code: "TIMEOUT" });
    const limited = new LoaderHarness().on("GET /api/progress", {
      error: "RATE_LIMITED",
      status: 429,
    });
    expect(await whereCheckStands(limited.deps())).toEqual({ kind: "error", code: "RATE_LIMITED" });
  });

  it("waits for a running job", async () => {
    const h = new LoaderHarness().on("GET /api/progress", { value: progress() });
    expect(await whereCheckStands(h.deps())).toEqual({ kind: "waiting" });
  });
});

describe("retryAfterGeneral", () => {
  it("reads the report when it is ready (happy path)", async () => {
    const h = new LoaderHarness()
      .on("GET /api/progress", { value: progress({ jobState: "completed", reportReady: true }) })
      .on("GET /api/report", { value: report(4) });
    expect(await retryAfterGeneral(h.deps())).toEqual({ kind: "report" });
  });

  it("routes by the job state, by no job, and by a failed read", async () => {
    const waiting = new LoaderHarness().on("GET /api/progress", { value: progress() });
    expect(await retryAfterGeneral(waiting.deps())).toEqual({ kind: "waiting" });
    const none = new LoaderHarness().on("GET /api/progress", { error: "NOT_FOUND", status: 404 });
    expect(await retryAfterGeneral(none.deps())).toEqual({ kind: "route", to: "/upload" });
    const down = new LoaderHarness().on("GET /api/progress", { error: "NETWORK" });
    expect(await retryAfterGeneral(down.deps())).toEqual({ kind: "error", code: "NETWORK" });
    const limited = new LoaderHarness().on("GET /api/progress", {
      error: "RATE_LIMITED",
      status: 429,
    });
    expect(await retryAfterGeneral(limited.deps())).toEqual({
      kind: "error",
      code: "RATE_LIMITED",
    });
  });
});

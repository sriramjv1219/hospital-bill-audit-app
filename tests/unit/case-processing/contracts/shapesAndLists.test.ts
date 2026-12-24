// case-processing code-generation Step 6: the contract additions of Step 3 (CN-CP1, CN-CP3, CN-CP5
// as extended, the registry entries of NFR8.2). Synthetic IDs only.
import { newId } from "@/contracts/server/ids/newId";
import { ALERT_EVENTS, LOG_EVENTS } from "@/contracts/server/log/events";
import {
  clearLogValueValidators,
  filterFields,
  LOG_VALUE_UNITS,
  log,
} from "@/contracts/server/log/logger";
import { raiseAlert } from "@/contracts/server/log/alerts";
import { entitiesOwnedBy, deletionList } from "@/contracts/server/registry/sessionKeyed";
import {
  PageToProcess,
  PagesToProcessAnswer,
  RunChecksAnswer,
} from "@/contracts/server/schemas/operations";
import { createCaseProcessing, entitiesMatchRegistry } from "@/units/case-processing";
import { registerCaseProcessingLogValues } from "@/units/case-processing/telemetry/logValues";
import { captureLogs } from "../../contracts/harness/logCapture";

const page = (over: Record<string, unknown> = {}) => ({
  fileId: newId("FileId"),
  pageId: newId("PageId"),
  pageNumber: 1,
  documentId: newId("DocumentId"),
  documentType: "final-bill",
  source: "pdf",
  ...over,
});

describe("C8 pagesToProcess source (CN-CP3)", () => {
  it.each(["pdf", "image"])("accepts a page with source %s", (source) => {
    expect(PageToProcess.safeParse(page({ source })).success).toBe(true);
  });

  it("refuses a page without a source, with another source, or with an unknown field", () => {
    const { source: _source, ...withoutSource } = page();
    void _source;
    expect(PageToProcess.safeParse(withoutSource).success).toBe(false);
    expect(PageToProcess.safeParse(page({ source: "photo" })).success).toBe(false);
    expect(PageToProcess.safeParse(page({ fileName: "bill.pdf" })).success).toBe(false);
  });

  it("bounds the answer at the 60 places a session holds", () => {
    expect(PagesToProcessAnswer.safeParse(Array.from({ length: 60 }, () => page())).success).toBe(
      true,
    );
    expect(PagesToProcessAnswer.safeParse(Array.from({ length: 61 }, () => page())).success).toBe(
      false,
    );
  });
});

describe("C10 runChecks purpose (CN-CP1)", () => {
  const answer = (over: Record<string, unknown> = {}) => ({
    checkRunId: newId("CheckRunId"),
    purpose: "first-look",
    outcomes: [],
    ...over,
  });

  it.each(["first-look", "full"])("accepts purpose %s", (purpose) => {
    expect(RunChecksAnswer.safeParse(answer({ purpose })).success).toBe(true);
  });

  it("refuses a missing or unknown purpose and an unknown field", () => {
    const { purpose: _purpose, ...withoutPurpose } = answer();
    void _purpose;
    expect(RunChecksAnswer.safeParse(withoutPurpose).success).toBe(false);
    expect(RunChecksAnswer.safeParse(answer({ purpose: "partial" })).success).toBe(false);
    expect(RunChecksAnswer.safeParse(answer({ reason: "x" })).success).toBe(false);
  });
});

describe("the session-keyed registry (NFR8.2)", () => {
  it("lists the three case-processing entities, and the unit lists the same", () => {
    expect(entitiesOwnedBy("case-processing")).toEqual([
      "ProcessingJob",
      "SessionProcessing",
      "ProcessingRateCount",
    ]);
    expect(createCaseProcessing().listSessionKeyedEntities()).toEqual(
      entitiesOwnedBy("case-processing"),
    );
    expect(entitiesMatchRegistry()).toBe(true);
    expect(deletionList()).toContain("case-processing");
  });
});

describe("the closed log lists (CN-CP5 as extended)", () => {
  const events = [
    ["job.queued", "info"],
    ["job.claimed", "info"],
    ["job.resumed", "warn"],
    ["job.timed-out", "warn"],
    ["job.failed", "warn"],
    ["job.first-look", "info"],
    ["job.report-ready", "info"],
    ["case-processing.queue", "info"],
    ["case-processing.running", "info"],
    ["case-processing.workers", "info"],
    ["case-processing.calls", "info"],
    ["case-processing.bad-calls", "info"],
    ["scheduled-job.lock-lost", "warn"],
  ] as const;

  it.each(events)("has %s at level %s", (event, level) => {
    expect(LOG_EVENTS[event]).toBe(level);
  });

  it("has the four alert events and the unit among the value-check units", () => {
    for (const alert of [
      "alert.case-processing.queue-age",
      "alert.case-processing.build-step-failed",
      "alert.case-processing.job-interrupted",
      "alert.case-processing.registration-failed",
    ] as const) {
      expect(ALERT_EVENTS).toContain(alert);
    }
    expect(LOG_VALUE_UNITS).toContain("case-processing");
  });

  it("writes a new event and an alert with only their allowed fields", () => {
    const logs = captureLogs();
    try {
      const jobId = newId("JobId");
      log("job.queued", { jobId, sessionId: newId("SessionId") } as never);
      raiseAlert("alert.case-processing.build-step-failed", { step: "findings" });
      const [queued, alert] = logs.lines();
      expect(queued).toMatchObject({ event: "job.queued", jobId, level: "info" });
      expect(queued).not.toHaveProperty("sessionId");
      expect(alert).toMatchObject({
        event: "alert.case-processing.build-step-failed",
        step: "findings",
        alert: true,
      });
    } finally {
      logs.stop();
    }
  });
});

describe("the unit's value checks (CN-CP5; observability-design section 5)", () => {
  beforeEach(() => {
    clearLogValueValidators();
    registerCaseProcessingLogValues();
  });
  afterAll(() => clearLogValueValidators());

  it.each([
    "STEP_FAILED",
    "STEP_TIMEOUT",
    "JOB_TIMEOUT",
    "INTERRUPTED",
    "RULES_UNAVAILABLE",
    "INTERNAL",
    "SESSION_INVALID",
  ])("keeps reasonCode %s", (reasonCode) => {
    expect(filterFields({ reasonCode })).toEqual({ reasonCode });
  });

  it.each([
    ["billKind", "typed"],
    ["billKind", "photo"],
    ["jobKind", "first"],
    ["jobKind", "follow-up"],
    ["jobKind", "retry"],
    ["fromStep", "read"],
    ["fromStep", "bill-model"],
    ["fromStep", "checks"],
  ])("keeps %s %s", (field, value) => {
    expect(filterFields({ [field]: value })).toEqual({ [field]: value });
  });

  it("drops an unknown value of each label", () => {
    expect(
      filterFields({
        reasonCode: "READ_FAILED_ON_PAGE",
        billKind: "scanned",
        jobKind: "urgent",
        fromStep: "findings",
      }),
    ).toEqual({});
  });

  it("drops every label when no unit registered a check", () => {
    clearLogValueValidators();
    expect(filterFields({ billKind: "typed", jobKind: "first", fromStep: "read" })).toEqual({});
  });
});

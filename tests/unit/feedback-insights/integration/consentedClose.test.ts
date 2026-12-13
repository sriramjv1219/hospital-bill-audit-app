// The consented close through the facade with the real bill-analysis and findings-report units
// (plan Step 19, Q11 A; S5, S14, S17; NFR8.1 to NFR8.4; BR4.2, BR5.1 to BR5.15). A helper performs
// the close as session-privacy will: `storeConsentedRecord` under CONSENTED_RECORD_POLICY, then
// `deleteSessionData`. The synthetic canary page carries a patient name, UHID, phone number,
// address, policy number and bill number, and a canary line text; the discharge-summary page carries
// a diagnosis and a procedure as read. Synthetic data only.
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { StoreConsentedRecordOutput } from "@/contracts/types/interfaces/units";
import { LateWriteGuard } from "@/contracts/server/guard/lateWriteGuard";
import { CONSENTED_RECORD_POLICY } from "@/contracts/server/retry/policies";
import { withRetry } from "@/contracts/server/retry/withRetry";
import { InMemoryGuardedSessionStore } from "@/contracts/server/store/guardedSessionStore";
import {
  createFeedbackInsights,
  InMemoryRecordStore,
  registerFeedbackInsightsLabels,
  systemClock,
} from "@/units/feedback-insights";
import type { FeedbackInsightsUnit } from "@/units/feedback-insights/facade/feedbackInsightsUnit";
import { captureLogs, type CapturedLogs } from "@/tests/unit/contracts/harness/logCapture";
import type { TestContainer } from "@/tests/unit/contracts/harness/standIns";
import {
  realUnitsContainer,
  reportedSession,
} from "@/tests/unit/feedback-insights/facade/realUnits";
import type { RuleSnapshot } from "@/contracts/types/shapes";

jest.setTimeout(60_000);

/** Every identifier and canary of the two synthetic pages. */
const PAGE_CANARIES = [
  "Canary Patient Zeta",
  "CANARY-UHID-7791",
  "90000 77791",
  "77 Canary Lane",
  "Testpur",
  "CANARY-POL-7791",
  "SYN-7791",
  "canary-age",
  "Canary line item omega",
  "Acute appendicitis",
  "Laparoscopic appendectomy",
];

let env: TestContainer;
let snapshot: RuleSnapshot;
let logs: CapturedLogs;

beforeAll(async () => {
  ({ env, snapshot } = await realUnitsContainer());
  registerFeedbackInsightsLabels();
});
beforeEach(() => (logs = captureLogs()));
afterEach(() => logs.stop());

/** A feedback-insights unit of its own on the container's real C10 and C11 units. */
function unit() {
  const sessionStore = new InMemoryGuardedSessionStore("feedback-insights", { clock: systemClock });
  const records = new InMemoryRecordStore({ clock: systemClock });
  const fi: FeedbackInsightsUnit = createFeedbackInsights({
    sessionStore,
    guard: new LateWriteGuard(),
    records,
    caseReader: env.c.billAnalysis,
    findingsReader: env.c.findingsReport,
    clock: systemClock,
  });
  return { fi, sessionStore, records };
}

/** The close with storage consent, as session-privacy's endSession will run it (C7; R-02). */
async function consentedClose(
  fi: FeedbackInsightsUnit,
  sessionId: SessionId,
): Promise<{ stored: Result<StoreConsentedRecordOutput>; deleted: boolean }> {
  const stored = await withRetry(CONSENTED_RECORD_POLICY, () => fi.storeConsentedRecord(sessionId));
  const deleted = await fi.deleteSessionData(sessionId);
  return { stored, deleted: deleted.ok };
}

describe("the consented close with the real units", () => {
  it("stores one de-identified record and deletes every session row (data inventory)", async () => {
    const { fi, sessionStore, records } = unit();
    const { sessionId, findingIds } = await reportedSession(env, snapshot, "canary-bill", [
      { page: "discharge-summary", documentType: "discharge-summary" },
    ]);
    expect(findingIds.length).toBeGreaterThan(0);
    const extract = await env.c.billAnalysis.consentedExtract(sessionId);
    if (!extract.ok) throw new Error("no extract");
    const lineIds = extract.value.lines.map((l) => l.lineId);
    expect(
      (
        await fi.rateFinding({
          sessionId,
          findingId: findingIds[0],
          rating: "wrong",
          fixedReason: "amount-wrong",
        })
      ).ok,
    ).toBe(true);
    expect((await fi.recordPlan({ sessionId, answer: "talk-to-billing-desk" })).ok).toBe(true);

    const close = await consentedClose(fi, sessionId);
    expect(close).toEqual({ stored: { ok: true, value: { stored: true } }, deleted: true });

    const stored = records.allRecords();
    expect(stored).toHaveLength(1);
    const [record] = stored;
    expect(record.hospital).toBe("Sample Care Hospital (synthetic)");
    expect(record.city).toBe("Bengaluru");
    expect(record.findings[0]).toMatchObject({ findingRef: "F1", rating: "wrong" });
    expect(record.planAnswer).toBe("talk-to-billing-desk");
    expect(record.procedures).toEqual([]);
    expect(record.diagnoses).toEqual([]);
    expect(record.proceduresNotOnList + record.diagnosesNotOnList).toBeGreaterThan(0);

    const text = JSON.stringify(stored);
    for (const canary of PAGE_CANARIES) expect(text).not.toContain(canary);
    expect(text).not.toContain(sessionId);
    for (const id of [...lineIds, ...findingIds]) expect(text).not.toContain(id);
    expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}(?!T)/);
    expect(text).not.toMatch(/ses_|lin_|fnd_|cas_|will-ask|not-pursuing/);

    expect(sessionStore.rowCount(sessionId)).toBe(0);
    expect(logs.raw()).not.toContain(record.recordId);
    for (const canary of PAGE_CANARIES) expect(logs.raw()).not.toContain(canary);
  });

  it("a repeated close leaves one record (BR5.9)", async () => {
    const { fi, records } = unit();
    const { sessionId } = await reportedSession(env, snapshot);
    const first = await withRetry(CONSENTED_RECORD_POLICY, () =>
      fi.storeConsentedRecord(sessionId),
    );
    const second = await withRetry(CONSENTED_RECORD_POLICY, () =>
      fi.storeConsentedRecord(sessionId),
    );
    expect([first.ok, second.ok]).toEqual([true, true]);
    expect(records.allRecords()).toHaveLength(1);
  });

  it("S17: a consented session with no case has nothing to store and logs nothing", async () => {
    const { fi, records } = unit();
    const { openSession } = await import("@/tests/unit/contracts/harness/standIns");
    const sessionId = await openSession(env.c);
    logs.stop();
    logs = captureLogs();
    const close = await consentedClose(fi, sessionId);
    expect(close.stored).toEqual({
      ok: true,
      value: { stored: false, reason: "nothing-to-store" },
    });
    expect(records.allRecords()).toEqual([]);
    // feedback-insights writes no line and no alert; bill-analysis's own boundary logs its NOT_FOUND.
    expect(logs.alerts()).toEqual([]);
    expect(logs.lines().filter((l) => l.code !== "NOT_FOUND" || l.step !== undefined)).toEqual([]);
  });

  it("S14: without consent the store is not called; deletion leaves no row and no record", async () => {
    const { fi, sessionStore, records } = unit();
    const { sessionId, findingIds } = await reportedSession(env, snapshot);
    await fi.rateFinding({ sessionId, findingId: findingIds[0], rating: "helpful" });
    await fi.recordPlan({ sessionId, answer: "not-decided" });
    await fi.addInsuranceInterest(sessionId);
    expect(sessionStore.rowCount(sessionId)).toBeGreaterThan(0);
    expect((await fi.deleteSessionData(sessionId)).ok).toBe(true);
    expect(sessionStore.rowCount(sessionId)).toBe(0);
    expect(records.allRecords()).toEqual([]);
    expect(code(await fi.storeConsentedRecord(sessionId))).toBe("STORE_FAILED");
    expect(records.allRecords()).toEqual([]);
  });

  it("the stored record is counted in the quality view, folded into Other while under 5", async () => {
    const { fi, records } = unit();
    const { sessionId } = await reportedSession(env, snapshot);
    await consentedClose(fi, sessionId);
    const view = await fi.groupedRatings();
    expect(view.ok && view.value).toMatchObject({
      totalRecords: "hidden",
      other: { records: "fewer than 5" },
    });
    expect(records.allRecords()).toHaveLength(1);
  });
});

function code(result: Result<unknown>) {
  return result.ok ? "OK" : result.error.code;
}

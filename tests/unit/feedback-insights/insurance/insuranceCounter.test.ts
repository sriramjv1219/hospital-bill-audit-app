// feedback-insights plan Step 10: the Insurance Check count (functional spec W3; S4; BR3.1 to BR3.4).
// Synthetic data only.
import { SESSION_ROW_KEY } from "@/units/feedback-insights/session/sessionFeedbackStore";
import { caseWith, setup } from "../logicHarness";

const counted = (result: { ok: boolean; value?: unknown; error?: { code: string } }) =>
  result.ok ? (result.value as { counted: boolean }).counted : result.error?.code;

describe("addInsuranceInterest (W3)", () => {
  it("S4: two clicks at the same moment, then a third, give true, false, false and a total of 1", async () => {
    const t = setup();
    const { sessionId } = t.session(0);
    t.setCase(sessionId, caseWith("cashless"));
    const pair = await Promise.all([
      t.insurance.addInsuranceInterest(sessionId),
      t.insurance.addInsuranceInterest(sessionId),
    ]);
    expect(pair.map(counted).sort()).toEqual([false, true]);
    expect(counted(await t.insurance.addInsuranceInterest(sessionId))).toBe(false);
    expect(await t.records.insuranceTotal()).toEqual({ ok: true, value: 1 });
    expect(await t.sessions.interest.find(sessionId, SESSION_ROW_KEY)).toEqual({
      ok: true,
      value: { sessionId },
    });
  });

  it("counts a reimbursement case", async () => {
    const t = setup();
    const { sessionId } = t.session(0);
    t.setCase(sessionId, caseWith("reimbursement"));
    expect(counted(await t.insurance.addInsuranceInterest(sessionId))).toBe(true);
    expect(await t.records.insuranceTotal()).toEqual({ ok: true, value: 1 });
  });

  it.each([
    ["a self-pay case", "self-pay" as string | undefined, true],
    ["a case with no payment mode", undefined, true],
    ["no case", undefined, false],
  ])("leaves the total and the flag unchanged for %s (BR3.1)", async (_name, mode, hasCase) => {
    const t = setup();
    const { sessionId } = t.session(0);
    if (hasCase) t.setCase(sessionId, caseWith(mode));
    expect(counted(await t.insurance.addInsuranceInterest(sessionId))).toBe(false);
    expect(await t.records.insuranceTotal()).toEqual({ ok: true, value: 0 });
    expect(t.store.rowCount(sessionId)).toBe(0);
  });

  it("a failed increment leaves neither the total nor the flag changed, so a retry counts (BR3.3)", async () => {
    let down = true;
    const t = setup({
      recordFault: (op) =>
        down && op === "incrementInsuranceTotal" ? "STORE_UNAVAILABLE" : undefined,
    });
    const { sessionId } = t.session(0);
    t.setCase(sessionId, caseWith("cashless"));
    expect(counted(await t.insurance.addInsuranceInterest(sessionId))).toBe("INTERNAL");
    expect(t.store.rowCount(sessionId)).toBe(0);
    expect(await t.records.insuranceTotal()).toEqual({ ok: true, value: 0 });
    down = false;
    expect(counted(await t.insurance.addInsuranceInterest(sessionId))).toBe(true);
    expect(await t.records.insuranceTotal()).toEqual({ ok: true, value: 1 });
  });

  it("a thrown increment is INTERNAL and removes the flag", async () => {
    const t = setup();
    const { sessionId } = t.session(0);
    t.setCase(sessionId, caseWith("cashless"));
    jest.spyOn(t.records, "incrementInsuranceTotal").mockRejectedValueOnce(new Error("boom"));
    expect(counted(await t.insurance.addInsuranceInterest(sessionId))).toBe("INTERNAL");
    expect(t.store.rowCount(sessionId)).toBe(0);
  });

  it("a failed case read is INTERNAL and writes nothing", async () => {
    const t = setup();
    const { sessionId } = t.session(0);
    t.failView("STORE_UNAVAILABLE");
    expect(counted(await t.insurance.addInsuranceInterest(sessionId))).toBe("INTERNAL");
    expect(t.store.rowCount(sessionId)).toBe(0);
    expect(t.guard.inFlightCount(sessionId)).toBe(0);
  });

  it("50 eligible sessions at once raise the total by 50", async () => {
    const t = setup();
    const sessions = Array.from({ length: 50 }, () => t.session(0).sessionId);
    for (const sessionId of sessions) t.setCase(sessionId, caseWith("cashless"));
    const results = await Promise.all(sessions.map((s) => t.insurance.addInsuranceInterest(s)));
    expect(results.every((r) => counted(r) === true)).toBe(true);
    expect(await t.records.insuranceTotal()).toEqual({ ok: true, value: 50 });
  });

  it("is SESSION_INVALID after deletion has started, and the total is kept", async () => {
    const t = setup();
    const { sessionId } = t.session(0);
    t.setCase(sessionId, caseWith("cashless"));
    await t.insurance.addInsuranceInterest(sessionId);
    await t.deleter.deleteSessionData(sessionId);
    expect(counted(await t.insurance.addInsuranceInterest(sessionId))).toBe("SESSION_INVALID");
    expect(await t.records.insuranceTotal()).toEqual({ ok: true, value: 1 });
    expect(t.store.rowCount(sessionId)).toBe(0);
  });

  it("refuses a malformed session ID", async () => {
    const t = setup();
    expect(counted(await t.insurance.addInsuranceInterest("nope" as never))).toBe(
      "VALIDATION_FAILED",
    );
  });
});

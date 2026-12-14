import { canRegisterReal, inForce } from "@/units/test-set-quality/model/residency";
import { startupChecks } from "@/units/test-set-quality/config";
import type { ResidencyDecisionRecord } from "@/units/test-set-quality/model/entities";

const decision: ResidencyDecisionRecord = {
  decisionId: "rsd_AAAAAAAAAAAAAAAAAAAAAA",
  decidedOn: "2026-12-01",
  summary: "made-up decision for tests",
  whereRecorded: "test",
  recordedBy: "stf_AAAAAAAAAAAAAAAAAAAAAA" as never,
  recordedAt: "2026-12-13T10:00:00.000Z",
  origin: "test-setup",
};

describe("the residency decision (BR10)", () => {
  it("is in force until withdrawn", () => {
    expect(inForce(decision)).toBe(true);
    expect(inForce({ ...decision, withdrawnAt: "2026-12-14T10:00:00.000Z" })).toBe(false);
    expect(inForce(undefined)).toBe(false);
  });

  it("allows real bills only while one is in force (BR1.3)", () => {
    expect(canRegisterReal(decision)).toBe(true);
    expect(canRegisterReal(undefined)).toBe(false);
  });

  it("accepts a test-setup decision only outside production (NFR7.12)", () => {
    expect(
      startupChecks({ nodeEnv: "test", decisionOrigin: "test-setup", betaEnabled: false }).ok,
    ).toBe(true);
    expect(
      startupChecks({ nodeEnv: "development", decisionOrigin: "test-setup", betaEnabled: false })
        .ok,
    ).toBe(true);
    const refused = startupChecks({
      nodeEnv: "production",
      decisionOrigin: "test-setup",
      betaEnabled: false,
    });
    expect(refused.ok).toBe(false);
    expect(
      startupChecks({ nodeEnv: "production", decisionOrigin: "staff", betaEnabled: false }).ok,
    ).toBe(true);
  });

  it("refuses the beta hand-over at start-up while no decision exists", () => {
    expect(
      startupChecks({ nodeEnv: "production", decisionOrigin: undefined, betaEnabled: true }).ok,
    ).toBe(false);
    expect(
      startupChecks({ nodeEnv: "production", decisionOrigin: "staff", betaEnabled: true }).ok,
    ).toBe(true);
  });
});

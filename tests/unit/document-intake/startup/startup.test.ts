// Start-up checks and the probe token match (code-generation Steps 56 and 58; BR8.6, NFR8.7,
// NFR9.1; infrastructure-design review R-06). Every token is generated here; none comes from a file.
import { BETA_OFF } from "@/units/document-intake/deletion/beta";
import { intakeStartupChecks, probeTokenMatches } from "@/units/document-intake/startup";
import { readIntakeConfig } from "@/units/document-intake/config";
import { betaOn, FakeSink } from "../deletion/betaFakes";
import { SESSION } from "../uploads/harness";
import { newId } from "@/contracts/server/ids/newId";

/** A token made in the test from two contracts IDs' random parts: 44 URL-safe characters. */
const newToken = () => `${newId("JobId").slice(4)}${newId("JobId").slice(4)}`;

const token = () => newToken();

describe("intakeStartupChecks", () => {
  it("refuses the launch profile with no residency decision in force", () => {
    const refused = intakeStartupChecks({
      profile: "launch",
      decisionOrigin: undefined,
      beta: BETA_OFF,
    });
    expect(!refused.ok && refused.error.reason).toContain("residency decision");
  });

  it("refuses the launch profile with the test set-up decision", () => {
    const refused = intakeStartupChecks({
      profile: "launch",
      decisionOrigin: "test-setup",
      beta: BETA_OFF,
    });
    expect(refused.ok).toBe(false);
  });

  it("starts the launch profile with a staff decision and the beta off", () => {
    expect(
      intakeStartupChecks({ profile: "launch", decisionOrigin: "staff", beta: BETA_OFF }).ok,
    ).toBe(true);
  });

  it("refuses the beta in the launch profile even with a decision (BR8.6)", () => {
    expect(
      intakeStartupChecks({
        profile: "launch",
        decisionOrigin: "staff",
        beta: betaOn(new FakeSink(), [SESSION]),
      }).ok,
    ).toBe(false);
  });

  it("refuses the beta without a residency decision in any profile", () => {
    const refused = intakeStartupChecks({
      profile: "test",
      decisionOrigin: undefined,
      beta: betaOn(new FakeSink(), [SESSION]),
    });
    expect(!refused.ok && refused.error.reason).toContain("beta");
    expect(
      intakeStartupChecks({
        profile: "test",
        decisionOrigin: "test-setup",
        beta: betaOn(new FakeSink(), [SESSION]),
      }).ok,
    ).toBe(true);
  });

  it("starts the dev and test profiles with nothing decided and the beta off", () => {
    expect(
      intakeStartupChecks({ profile: "test", decisionOrigin: undefined, beta: BETA_OFF }).ok,
    ).toBe(true);
    expect(
      intakeStartupChecks({ profile: "skeleton", decisionOrigin: undefined, beta: BETA_OFF }).ok,
    ).toBe(true);
  });
});

describe("probeTokenMatches (R-06)", () => {
  it("matches the configured token only", () => {
    const t = token();
    expect(probeTokenMatches(t, t)).toBe(true);
    expect(probeTokenMatches(t, token())).toBe(false);
  });

  it("matches nothing when no token is configured", () => {
    expect(probeTokenMatches(undefined, token())).toBe(false);
    expect(probeTokenMatches(undefined, undefined)).toBe(false);
  });

  it("refuses a missing, short, long or malformed token", () => {
    const t = token();
    expect(probeTokenMatches(t, undefined)).toBe(false);
    expect(probeTokenMatches(t, t.slice(0, 20))).toBe(false);
    expect(probeTokenMatches(t, `${t}${"a".repeat(200)}`)).toBe(false);
    expect(probeTokenMatches(t, `${t.slice(0, -1)}!`)).toBe(false);
    expect(probeTokenMatches(t, 42)).toBe(false);
  });

  it("refuses a configured value that is not in the token form", () => {
    expect(probeTokenMatches("short", "short")).toBe(false);
  });

  it("is read by the config only on the web process and only in its form", () => {
    const t = token();
    expect(readIntakeConfig({ DOCUMENT_INTAKE_PROBE_TOKEN: t }, "test")).toMatchObject({
      ok: true,
      value: { probeToken: t },
    });
    const worker = readIntakeConfig(
      { DOCUMENT_INTAKE_PROCESS: "worker", DOCUMENT_INTAKE_PROBE_TOKEN: t },
      "test",
    );
    expect(!worker.ok && worker.error.reason).not.toContain(t);
    const bad = readIntakeConfig({ DOCUMENT_INTAKE_PROBE_TOKEN: "x" }, "test");
    expect(bad.ok).toBe(false);
  });
});

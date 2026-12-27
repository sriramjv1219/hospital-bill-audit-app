// Runner readiness for session-privacy's unit tests (code-generation Step 2): the unit's
// configuration loads under Jest with the `test` profile. Synthetic data only; no store, no network.
import {
  readSessionPrivacyConfig,
  SESSION_PRIVACY_ENV_NAMES,
} from "@/units/session-privacy/config";

describe("session-privacy unit runner readiness", () => {
  it("loads the configuration of an app process in the test profile", () => {
    const config = readSessionPrivacyConfig({}, "test", "app");
    expect(config).toMatchObject({
      ok: true,
      value: { process: "app", afterResponse: "available", betaEnabled: false, timeScale: 1 },
    });
    expect(SESSION_PRIVACY_ENV_NAMES).toContain("SESSION_PRIVACY_AFTER_RESPONSE");
  });
});

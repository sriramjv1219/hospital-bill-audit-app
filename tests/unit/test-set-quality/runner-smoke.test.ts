// Runner readiness for test-set-quality (code-generation Step 2): proves the Jest set-up the unit's
// tests rely on, before the first test step.
import "server-only";
import nextConfig from "@/next.config";
import { readTestSetConfig } from "@/units/test-set-quality";
import { makeHarness } from "./harness";

describe("test-set-quality Jest runner readiness", () => {
  it("runs in the node environment and maps server-only to an empty module", () => {
    expect(typeof window).toBe("undefined");
    expect(jest.requireActual("server-only")).toEqual({});
  });

  it("keeps agentFeedback off (NFR21.1)", () => {
    expect(nextConfig.experimental?.agentFeedback).toBeUndefined();
  });

  it("builds the unit and an operation not built yet answers NOT_IMPLEMENTED", async () => {
    const { unit } = makeHarness();
    const answer = await unit.dashboard();
    expect(answer).toEqual({ ok: false, error: { code: "NOT_IMPLEMENTED", reason: "stand-in" } });
  });

  it("reads the configuration of a web process with no credentials", () => {
    const config = readTestSetConfig({ TEST_SET_PROCESS: "web" });
    expect(config.ok).toBe(true);
  });
});

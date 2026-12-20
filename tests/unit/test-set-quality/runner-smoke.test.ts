// Runner readiness for test-set-quality (code-generation Step 2): proves the Jest set-up the unit's
// tests rely on, before the first test step.
import "server-only";
import nextConfig from "@/next.config";
import { readTestSetConfig } from "@/units/test-set-quality";
import type { StaffId } from "@/contracts/types/ids";
import { makeHarness } from "./harness";

const OPS = "stf_OPSAAAAAAAAAAAAAAAAAAA" as StaffId;

describe("test-set-quality Jest runner readiness", () => {
  it("runs in the node environment and maps server-only to an empty module", () => {
    expect(typeof window).toBe("undefined");
    expect(jest.requireActual("server-only")).toEqual({});
  });

  it("keeps agentFeedback off (NFR21.1)", () => {
    expect(nextConfig.experimental?.agentFeedback).toBeUndefined();
  });

  it("builds the unit, and every operation is built (Group 3 done): a dashboard with no run", async () => {
    const { unit, access } = makeHarness();
    access.grant(OPS, "ops");
    const answer = await unit.dashboard({ staffId: OPS });
    expect(answer.ok).toBe(true);
    if (answer.ok) expect(answer.value.state).toBe("no-run-yet");
  });

  it("reads the configuration of a web process with no credentials", () => {
    const config = readTestSetConfig({ TEST_SET_PROCESS: "web" });
    expect(config.ok).toBe(true);
  });
});

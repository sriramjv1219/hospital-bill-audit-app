// Runner readiness for document-intake (code-generation Step 2): proves the Jest set-up the unit's
// tests rely on, before the first test step.
import "server-only";
import nextConfig from "@/next.config";
import { readIntakeConfig, systemClock } from "@/units/document-intake";

describe("document-intake Jest runner readiness", () => {
  it("runs in the node environment and maps server-only to an empty module", () => {
    expect(typeof window).toBe("undefined");
    expect(jest.requireActual("server-only")).toEqual({});
  });

  it("keeps agentFeedback off (NFR21.1)", () => {
    expect(nextConfig.experimental?.agentFeedback).toBeUndefined();
  });

  it("imports the unit's facade and reads a web process with no credentials", () => {
    expect(typeof systemClock.now()).toBe("number");
    const config = readIntakeConfig({ DOCUMENT_INTAKE_PROCESS: "web" }, "test");
    expect(config.ok).toBe(true);
  });
});

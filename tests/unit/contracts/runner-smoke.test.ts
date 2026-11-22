// Runner readiness (plan Step 2): proves the Jest set-up the unit's tests rely on.
import "server-only";
import nextConfig from "@/next.config";

describe("Jest runner readiness", () => {
  it("runs in the node environment by default", () => {
    expect(typeof window).toBe("undefined");
  });

  it("maps the server-only marker to an empty module in tests", () => {
    // The import above would throw outside a react-server build if it were not mapped.
    expect(jest.requireActual("server-only")).toEqual({});
  });

  it("resolves the @/ alias and keeps agentFeedback off (NFR21.1, TS-9)", () => {
    expect(nextConfig.poweredByHeader).toBe(false);
    expect(nextConfig.experimental?.agentFeedback).toBeUndefined();
  });
});

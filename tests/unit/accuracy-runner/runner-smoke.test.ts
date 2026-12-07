// Runner readiness for accuracy-runner (code-generation plan Step 2): the Jest set-up this unit's
// tests rely on. The facades import `server-only`, which jest.config.ts maps to an empty module,
// exactly as the bill-analysis and rules-access tests rely on. Synthetic data only.
import "server-only";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import fc from "fast-check";
import { createBillAnalysis } from "@/units/bill-analysis";
import { createRulesAccess } from "@/units/rules-access";

const ROOT = path.resolve(__dirname, "../../..");

describe("accuracy-runner Jest runner readiness", () => {
  it("runs in the node environment with the server-only marker mapped", () => {
    expect(typeof window).toBe("undefined");
    expect(jest.requireActual("server-only")).toEqual({});
  });

  it("loads the bill-analysis and rules-access facades under Jest", () => {
    expect(typeof createBillAnalysis).toBe("function");
    expect(typeof createRulesAccess).toBe("function");
  });

  it("has fast-check for property tests", () => {
    fc.assert(fc.property(fc.integer(), (n) => n + 0 === n));
  });

  it("makes test folders under the system temp directory, never in the repository", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "accuracy-smoke-"));
    try {
      expect(path.relative(ROOT, dir).startsWith("..")).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

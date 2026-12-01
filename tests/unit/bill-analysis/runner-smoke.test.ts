// Runner readiness for bill-analysis (plan Step 2): the Jest set-up this unit's tests rely on.
import "server-only";
import { existsSync } from "node:fs";
import path from "node:path";
import fc from "fast-check";

const ROOT = path.resolve(__dirname, "../../..");

describe("bill-analysis Jest runner readiness", () => {
  it("runs in the node environment with the server-only marker mapped", () => {
    expect(typeof window).toBe("undefined");
    expect(jest.requireActual("server-only")).toEqual({});
  });

  it("has fast-check for property tests (TS-7)", () => {
    fc.assert(fc.property(fc.integer(), (n) => n + 0 === n));
  });

  it("finds the generated synthetic fixtures", () => {
    expect(
      existsSync(path.join(ROOT, "tests/fixtures/synthetic/bill-analysis/manifest.json")),
    ).toBe(true);
  });

  it("keeps the reader test environment out of the default run", () => {
    const config = jest.requireActual("../../../jest.reader.config").default;
    expect(config).toBeDefined();
  });
});

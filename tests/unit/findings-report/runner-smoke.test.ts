// Runner readiness for the findings-report unit tests (plan Step 2): the default Jest config
// resolves the `@/` alias, maps `server-only` to an empty module, and runs under tests/unit.
describe("findings-report unit test runner", () => {
  it("loads the unit facade through the alias with server-only mapped", async () => {
    const unit = await import("@/units/findings-report");
    expect(unit).toBeDefined();
  });

  it("loads the boundary module", async () => {
    await expect(import("@/units/findings-report/boundary")).resolves.toBeDefined();
  });

  it("has Web Crypto for the finding IDs", () => {
    expect(typeof globalThis.crypto?.subtle?.sign).toBe("function");
  });
});

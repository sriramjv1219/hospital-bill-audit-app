// Runner readiness for the feedback-insights performance environment (plan Step 2).
describe("feedback-insights performance runner", () => {
  it("runs in the node environment with the unit alias", async () => {
    expect(typeof process.hrtime.bigint()).toBe("bigint");
    const unit = await import("@/units/feedback-insights");
    expect(unit.systemClock).toBeDefined();
  });

  it("measures elapsed time with a monotonic clock", () => {
    const start = process.hrtime.bigint();
    let sum = 0;
    for (let i = 0; i < 1000; i += 1) sum += i;
    expect(sum).toBe(499500);
    expect(process.hrtime.bigint() >= start).toBe(true);
  });
});

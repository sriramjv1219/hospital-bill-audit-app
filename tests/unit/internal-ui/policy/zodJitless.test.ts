// internal-ui code-generation Group 2 (NFR7.3): the browser start file turns zod's just-in-time
// parser off, so no object schema probes `new Function` under the strict policy.
type WithZodConfig = { __zod_globalConfig?: Record<string, unknown> };

describe("instrumentation-client", () => {
  afterEach(() => {
    delete (globalThis as WithZodConfig).__zod_globalConfig;
  });

  it("sets jitless where zod reads it, keeping other settings", async () => {
    (globalThis as WithZodConfig).__zod_globalConfig = { customError: undefined };
    await jest.isolateModulesAsync(async () => {
      await import("@/instrumentation-client");
      const { config } = await import("zod");
      expect(config().jitless).toBe(true);
    });
    expect((globalThis as WithZodConfig).__zod_globalConfig).toHaveProperty("customError");
  });

  it("makes object schemas without probing new Function", async () => {
    await jest.isolateModulesAsync(async () => {
      await import("@/instrumentation-client");
      const probe = jest.spyOn(globalThis, "Function");
      const { z } = await import("zod");
      const schema = z.strictObject({ a: z.string() });
      expect(schema.safeParse({ a: "x" }).success).toBe(true);
      expect(probe).not.toHaveBeenCalled();
      probe.mockRestore();
    });
  });
});

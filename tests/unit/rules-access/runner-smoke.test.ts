// Runner readiness (plan Step 2): proves the Jest set-up the rules-access tests rely on. Playwright's
// own readiness is shown by `npx playwright test` in the group's check set.
import "server-only";
import { readFileSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { createRulesAccess } from "@/units/rules-access";
import { InMemoryRulesAccessStore } from "@/units/rules-access/store/memoryStore";

describe("rules-access runner readiness", () => {
  it("runs in the node environment on the pinned Node version", () => {
    expect(typeof window).toBe("undefined");
    const pinned = readFileSync(path.join(process.cwd(), ".nvmrc"), "utf8").trim();
    expect(`v${process.versions.node}`).toBe(pinned);
  });

  it("maps the server-only marker so server modules load in tests", () => {
    expect(jest.requireActual("server-only")).toEqual({});
  });

  it("resolves the @/ alias and builds the unit over the in-memory store", () => {
    const unit = createRulesAccess({ store: new InMemoryRulesAccessStore() });
    expect(typeof unit.pinSnapshot).toBe("function");
    expect(z.strictObject({}).safeParse({ extra: 1 }).success).toBe(false);
  });
});

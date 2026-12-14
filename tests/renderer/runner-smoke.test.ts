// Runner readiness for the renderer tests (code-generation Step 2): the renderer Jest config runs,
// in the node environment, one test file at a time.
import { existsSync } from "node:fs";
import path from "node:path";
import { RENDER_DPI, MAX_PIXELS } from "@/units/test-set-quality/render/protocol";

describe("renderer Jest runner readiness", () => {
  it("runs in the node environment with the @/ alias", () => {
    expect(typeof window).toBe("undefined");
    expect(RENDER_DPI).toBe(150);
    expect(MAX_PIXELS).toBe(4000);
  });

  it("finds the renderer sources", () => {
    expect(existsSync(path.join(process.cwd(), "renderer", "src", "main.ts"))).toBe(true);
  });
});

// Runner readiness for document-intake's renderer tests (code-generation Step 2): the renderer
// Jest config runs, in the node environment, and finds the renderer sources the intake modes extend.
import { existsSync } from "node:fs";
import path from "node:path";

describe("document-intake renderer Jest runner readiness", () => {
  it("runs in the node environment with the @/ alias", async () => {
    expect(typeof window).toBe("undefined");
    const config = await import("@/units/document-intake/config");
    expect(config.DEFAULT_PERMITS).toBe(4);
  });

  it("finds the renderer program and its launcher units", () => {
    for (const file of ["src/main.ts", "launcher/hbc-renderer.socket", "Dockerfile"]) {
      expect(existsSync(path.join(process.cwd(), "renderer", file))).toBe(true);
    }
  });
});

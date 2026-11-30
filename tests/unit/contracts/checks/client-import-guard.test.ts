// Tests for scripts/check-client-import-guard.mjs (NFR7.6): the verdict on a build result,
// and that the temporary client component is always removed.
import { access, readFile } from "node:fs/promises";
import path from "node:path";
import {
  classifyBuild,
  FIXTURE_DIR,
  FIXTURE_SOURCE,
  main,
} from "@/scripts/lib/client-import-guard.mjs";
import { captureOutput, makeTempDir } from "./helpers";

const GUARD_OUTPUT = `Error: Turbopack build failed with 2 errors:
./contracts/server/errors/registry.ts:1:1
Error: You're importing a module that depends on "server-only".
  ./app/client-import-guard-fixture/page.tsx [Client Component Browser]`;

const exists = (file: string) =>
  access(file).then(
    () => true,
    () => false,
  );

describe("classifyBuild", () => {
  it("is guarded when the build fails on server-only, traced to the fixture", () => {
    expect(classifyBuild(1, GUARD_OUTPUT)).toBe("guarded");
  });

  it("is not guarded when the build succeeds", () => {
    expect(classifyBuild(0, "Compiled successfully")).toBe("not-guarded");
  });

  it("is another failure when the build fails for an unrelated reason or elsewhere", () => {
    expect(classifyBuild(1, "Type error: something else")).toBe("other-failure");
    expect(classifyBuild(1, 'depends on "server-only" in ./app/other/page.tsx')).toBe(
      "other-failure",
    );
  });
});

describe("main", () => {
  it("writes a client fixture importing contracts/server, then removes it, passing when guarded", async () => {
    const { dir, cleanup } = await makeTempDir();
    const out = captureOutput();
    let seenSource = "";
    const code = await main({
      root: dir,
      out: out.out,
      runBuild: async () => {
        seenSource = await readFile(path.join(dir, FIXTURE_DIR, "page.tsx"), "utf8");
        return { exitCode: 1, output: GUARD_OUTPUT };
      },
    });
    expect(code).toBe(0);
    expect(seenSource).toBe(FIXTURE_SOURCE);
    expect(seenSource.startsWith('"use client";')).toBe(true);
    expect(seenSource).toContain("@/contracts/server/");
    expect(await exists(path.join(dir, FIXTURE_DIR))).toBe(false);
    await cleanup();
  });

  it("fails when the build succeeds, and when it fails for another reason", async () => {
    const { dir, cleanup } = await makeTempDir();
    const out = captureOutput();
    expect(
      await main({ root: dir, out: out.out, runBuild: async () => ({ exitCode: 0, output: "" }) }),
    ).toBe(1);
    expect(
      await main({ root: dir, out: out.out, runBuild: async () => ({ exitCode: 1, output: "x" }) }),
    ).toBe(1);
    expect(out.errors().join("\n")).toMatch(/built successfully[\s\S]*unproven/);
    await cleanup();
  });

  it("removes the fixture even when the build throws", async () => {
    const { dir, cleanup } = await makeTempDir();
    await expect(
      main({
        root: dir,
        out: captureOutput().out,
        runBuild: async () => {
          throw new Error("spawn failed");
        },
      }),
    ).rejects.toThrow("spawn failed");
    expect(await exists(path.join(dir, FIXTURE_DIR))).toBe(false);
    await cleanup();
  });
});

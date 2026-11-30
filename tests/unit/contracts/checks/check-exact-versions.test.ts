// Tests for scripts/check-exact-versions.mjs (TS-6, NFR7.9).
import { writeFile } from "node:fs/promises";

import {
  classifyVersionSpec,
  findInexactRuntimeVersions,
  main,
} from "@/scripts/lib/exact-versions.mjs";

import { captureOutput, makeTempDir, runScript, writeJson } from "./helpers";

describe("classifyVersionSpec", () => {
  it.each(["4.6.7", "10.4.0", "1.0.0-beta.2", "2.3.4+build.5"])("accepts exact %s", (spec) => {
    expect(classifyVersionSpec(spec)).toBeNull();
  });

  it.each([
    ["^4.6.7", "caret"],
    ["~4.6.7", "tilde"],
    [">=4.0.0", "range"],
    ["4.x", "range"],
    ["*", "range"],
    ["4.6", "range"],
    ["1.0.0 - 2.0.0", "range"],
    ["4.0.0 || 5.0.0", "range"],
    ["latest", "tag"],
    ["next", "tag"],
    ["https://example.test/pkg.tgz", "url"],
    ["git+https://example.test/repo.git", "url"],
    ["github:someone/pkg", "url"],
    ["someone/pkg", "url"],
    ["file:../pkg", "url"],
    ["npm:zod@4.6.7", "url"],
  ])("refuses %s as %s", (spec, problem) => {
    expect(classifyVersionSpec(spec)).toBe(problem);
  });

  it("refuses a value that is not a string", () => {
    expect(classifyVersionSpec(4)).toBe("not-a-string");
  });
});

describe("findInexactRuntimeVersions", () => {
  it("passes when every runtime dependency is exact", () => {
    expect(findInexactRuntimeVersions({ dependencies: { zod: "4.6.7", pino: "10.4.0" } })).toEqual(
      [],
    );
  });

  it("lets development dependencies keep caret ranges", () => {
    const pkg = {
      dependencies: { zod: "4.6.7" },
      devDependencies: { jest: "^30.5.2", typescript: "^5", prettier: "~3.10.1" },
    };
    expect(findInexactRuntimeVersions(pkg)).toEqual([]);
  });

  it("reports every inexact runtime entry, naming the field and the problem", () => {
    const pkg = {
      dependencies: { a: "^1.0.0", b: "~1.0.0", c: ">1", d: "latest", e: "https://x.test/e.tgz" },
      optionalDependencies: { f: "^2.0.0" },
    };
    const problems = findInexactRuntimeVersions(pkg).map(
      (p) => `${p.field}.${p.name}:${p.problem}`,
    );
    expect(problems).toEqual([
      "dependencies.a:caret",
      "dependencies.b:tilde",
      "dependencies.c:range",
      "dependencies.d:tag",
      "dependencies.e:url",
      "optionalDependencies.f:caret",
    ]);
  });

  it("passes a package with no runtime dependencies", () => {
    expect(findInexactRuntimeVersions({ name: "x" })).toEqual([]);
  });

  it("reports a dependencies field that is not an object", () => {
    expect(findInexactRuntimeVersions({ dependencies: ["zod"] })[0].problem).toBe("not-an-object");
  });

  it("throws on a package.json that is not an object", () => {
    expect(() => findInexactRuntimeVersions([] as unknown as Record<string, unknown>)).toThrow(
      TypeError,
    );
  });
});

describe("check-exact-versions main", () => {
  let tmp: Awaited<ReturnType<typeof makeTempDir>>;
  beforeEach(async () => {
    tmp = await makeTempDir();
  });
  afterEach(() => tmp.cleanup());

  it("exits 0 for an exact package.json", async () => {
    const file = await writeJson(tmp.dir, "package.json", { dependencies: { zod: "4.6.7" } });
    const capture = captureOutput();
    expect(await main([file], capture.out)).toBe(0);
    expect(capture.errors()).toEqual([]);
  });

  it("exits 1 and names the offending entry for a caret runtime dependency", async () => {
    const file = await writeJson(tmp.dir, "package.json", { dependencies: { zod: "^4.6.7" } });
    const capture = captureOutput();
    expect(await main([file], capture.out)).toBe(1);
    expect(capture.all()).toContain('dependencies.zod = "^4.6.7"');
  });

  it("exits 2 when the file cannot be read or parsed", async () => {
    const capture = captureOutput();
    expect(await main([`${tmp.dir}/missing.json`], capture.out)).toBe(2);
    const bad = `${tmp.dir}/bad.json`;
    await writeFile(bad, "{", "utf8");
    expect(await main([bad], capture.out)).toBe(2);
    const notObject = await writeJson(tmp.dir, "array.json", []);
    expect(await main([notObject], capture.out)).toBe(2);
  });

  it("passes on the repository's own package.json through the real command line", async () => {
    const result = await runScript("check-exact-versions.mjs", []);
    expect(result.code).toBe(0);
  });

  it("fails through the real command line on a tag version", async () => {
    const file = await writeJson(tmp.dir, "package.json", { dependencies: { zod: "latest" } });
    const result = await runScript("check-exact-versions.mjs", [file]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain("(tag)");
  });
});

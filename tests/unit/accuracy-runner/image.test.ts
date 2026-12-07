// The accuracy-runner image definition, its build information and the unit's code search
// (accuracy-runner plan Step 16; cicd-pipeline.md section 4; security-design.md sections 1 and 10;
// NFR7.6, NFR7.7, NFR7.8, NFR16.1). No Docker: these read the files, and the bundle is built into a
// folder under the OS temp folder.
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BuildInfo } from "@/units/accuracy-runner/runner/model/buildInfo";
import { GENERATOR_VERSION } from "@/scripts/synthetic-bills/testset/version";
import { digestOf, logicFiles } from "@/scripts/lib/logic-digest.mjs";
import {
  ENTRIES,
  buildInfo,
  generatorVersion,
  main as bundleMain,
} from "@/scripts/accuracy/bundle.mjs";

jest.setTimeout(120_000);

const ROOT = path.resolve(__dirname, "../../..");
const read = (file: string) => readFile(path.join(ROOT, file), "utf8");

/** The Dockerfile's instructions, one per entry, with line continuations joined. */
async function instructions(): Promise<string[]> {
  const text = (await read("accuracy-runner/Dockerfile")).replace(/\\\n/g, " ");
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith("#"));
}

describe("accuracy-runner/Dockerfile", () => {
  it("pins every base by digest, and uses the reader image's own bases", async () => {
    const froms = (await instructions()).filter((l) => l.startsWith("FROM "));
    expect(froms).toHaveLength(3);
    for (const from of froms) expect(from).toMatch(/^FROM \S+@sha256:[0-9a-f]{64}( AS [a-z-]+)?$/);
    const readerFroms = (await read("reader/Dockerfile"))
      .split("\n")
      .filter((l) => l.startsWith("FROM "))
      .map((l) => l.split(/\s+/)[1]);
    for (const from of froms) expect(readerFroms).toContain(from.split(/\s+/)[1]);
  });

  it("builds on Node from .nvmrc and runs the final stage as nonroot", async () => {
    const lines = await instructions();
    const nvmrc = (await read(".nvmrc")).trim().replace(/^v/, "");
    const builds = lines.filter((l) => / AS (reader-build|runner-build)$/.test(l));
    expect(builds).toHaveLength(2);
    for (const b of builds) expect(b).toContain(`node:${nvmrc}-`);
    const final = lines.slice(lines.lastIndexOf(lines.filter((l) => l.startsWith("FROM ")).pop()!));
    expect(final[0]).toMatch(/distroless\/nodejs24-debian13:nonroot@sha256:/);
    expect(final).toContain("USER nonroot");
    expect(final.filter((l) => l.startsWith("USER "))).toEqual(["USER nonroot"]);
    expect(final).toContain('ENTRYPOINT ["/nodejs/bin/node", "/app/runner.mjs"]');
  });

  it("copies only named folders and files, and /app and /reader owned by root", async () => {
    const copies = (await instructions()).filter((l) => l.startsWith("COPY "));
    for (const copy of copies) {
      const parts = copy.split(/\s+/).filter((p) => !p.startsWith("--"));
      const sources = parts.slice(1, -1);
      for (const src of sources) {
        expect(src).not.toMatch(/^\.\/?$|\*/);
      }
    }
    const final = copies.filter((c) => c.includes("--from="));
    expect(final).toEqual([
      "COPY --from=reader-build --chown=root:root /reader /reader",
      "COPY --from=runner-build --chown=root:root /app /app",
    ]);
    const text = await read("accuracy-runner/Dockerfile");
    expect(text).toMatch(/chmod -R a-w \/reader/);
    expect(text).toMatch(/chmod -R a-w \/app/);
  });

  it("sets the folder values of security-design section 1 and telemetry off", async () => {
    const env = (await instructions()).filter((l) => l.startsWith("ENV ")).pop()!;
    for (const pair of [
      "TMPDIR=/reader-tmp/tmp",
      "READER_TMP=/reader-tmp",
      "HOME=/reader-tmp/home",
      "XDG_CACHE_HOME=/reader-tmp/cache",
      "npm_config_cache=/reader-tmp/cache/npm",
      "NEXT_TELEMETRY_DISABLED=1",
    ]) {
      expect(env).toContain(pair);
    }
  });

  it("installs from the lockfiles with no install scripts and bundles start.ts", async () => {
    const runs = (await instructions()).filter((l) => l.startsWith("RUN "));
    expect(runs.some((r) => r.includes("npm ci --omit=dev --ignore-scripts"))).toBe(true);
    expect(runs.some((r) => /npm ci --ignore-scripts(?! --omit)/.test(r))).toBe(true);
    expect(runs.some((r) => r.includes("node scripts/check-logic-digest.mjs"))).toBe(true);
    expect(runs.some((r) => r.includes('--commit "${CODE_COMMIT}"'))).toBe(true);
    expect(ENTRIES.runner).toBe("units/accuracy-runner/runner/start.ts");
  });
});

describe(".dockerignore", () => {
  it("leaves out everything not named, including aidlc/, .claude/, .git/ and tests/", async () => {
    const lines = (await read(".dockerignore"))
      .split("\n")
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#"));
    expect(lines[0]).toBe("*");
    for (const out of ["aidlc", ".claude", ".git", "tests", "**/node_modules"]) {
      expect(lines).toContain(out);
    }
    const allowed = lines.filter((l) => l.startsWith("!"));
    for (const a of allowed) expect(a).not.toMatch(/^!(aidlc|\.claude|\.git|tests|PRDs)/);
  });
});

describe("build-info.json", () => {
  it("holds the commit, the check-logic digest and the generator version, and the runner accepts it", async () => {
    const commit = "0123456789abcdef0123456789abcdef01234567";
    const info = await buildInfo(commit, ROOT);
    expect(info).toEqual({
      schemaVersion: 1,
      commit,
      checkLogicDigest: digestOf(await logicFiles(ROOT)),
      generatorVersion: GENERATOR_VERSION,
    });
    expect(BuildInfo.parse(info)).toEqual(info);
    expect(await generatorVersion(ROOT)).toBe(GENERATOR_VERSION);
    await expect(buildInfo("not-a-commit", ROOT)).rejects.toThrow();
  });

  it("is written beside runner.mjs and generator.mjs by the bundle command", async () => {
    const out = await mkdtemp(path.join(os.tmpdir(), "accuracy-bundle-"));
    try {
      const commit = "fedcba9876543210fedcba9876543210fedcba98";
      expect(await bundleMain(["--out", out, "--commit", commit])).toBe(0);
      expect((await readdir(out)).sort()).toEqual([
        "build-info.json",
        "generator.mjs",
        "runner.mjs",
      ]);
      const info = BuildInfo.parse(
        JSON.parse(await readFile(path.join(out, "build-info.json"), "utf8")),
      );
      expect(info.commit).toBe(commit);
      const runner = await readFile(path.join(out, "runner.mjs"), "utf8");
      expect(runner).toContain("/app/build-info.json");
      expect(runner).not.toContain(
        'throw new Error("This module cannot be imported from a Client Component',
      );
      expect(await bundleMain(["--out", out])).toBe(1);
    } finally {
      await rm(out, { recursive: true, force: true });
    }
  });
});

describe("code search of units/accuracy-runner (NFR7.7, NFR7.8)", () => {
  async function files(dir: string): Promise<string[]> {
    const out: string[] = [];
    for (const e of await readdir(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) out.push(...(await files(p)));
      else if (/\.(ts|mjs|js|json)$/.test(e.name)) out.push(p);
    }
    return out;
  }

  it("finds no store connection, credential or environment-variable secret", async () => {
    const all = await files(path.join(ROOT, "units/accuracy-runner"));
    expect(all.length).toBeGreaterThan(10);
    for (const file of all) {
      const code = (await readFile(file, "utf8"))
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      const rel = path.relative(ROOT, file);
      expect([rel, /postgres(ql)?:\/\//i.test(code)]).toEqual([rel, false]);
      expect([
        rel,
        /from "pg"|require\("pg"\)|PgRulesAccessStore|PgAccessStore/.test(code),
      ]).toEqual([rel, false]);
      expect([
        rel,
        /DATABASE_URL|password|secret|api[_-]?key|bearer|credential/i.test(code),
      ]).toEqual([rel, false]);
      const envReads = [...code.matchAll(/process\.env\.([A-Za-z_]+)/g)].map((m) => m[1]);
      expect([rel, envReads.filter((n) => n !== "PATH")]).toEqual([rel, []]);
      expect([rel, /process\.env\[/.test(code)]).toEqual([rel, false]);
    }
  });
});

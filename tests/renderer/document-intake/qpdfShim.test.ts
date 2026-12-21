// The qpdf loader's shim and pin (document-intake code-generation Step 15; the founder's decision of
// 2026-12-21). Each check runs renderer/src/intake/qpdfLoad.ts in its own Node process under the
// renderer's permission flags: the shim answers "constants" only and refuses every other name,
// `process.binding` is the original function again after the load, and a changed qpdf.js build is
// refused before it runs. Synthetic only; nothing is read but the program folders and a temporary
// copy of the pinned build.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

jest.setTimeout(120_000);

const ROOT = process.cwd();
const LOADER = path.join(ROOT, "renderer", "src", "intake", "qpdfLoad.ts");
const QPDF_PACKAGE = path.join(ROOT, "node_modules", "@neslinesli93", "qpdf-wasm");

let dir: string;
beforeAll(() => {
  dir = realpathSync(mkdtempSync(path.join(tmpdir(), "di-qpdf-shim-")));
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Runs `body` (an ES module body with `loader` imported) under the renderer's permission flags. */
function run(
  body: string,
  extraRead: string[] = [],
): { stdout: string; stderr: string; status: number | null } {
  const script = path.join(dir, `probe-${Math.random().toString(36).slice(2)}.mjs`);
  writeFileSync(script, `import * as loader from ${JSON.stringify(LOADER)};\n${body}\n`);
  const result = spawnSync(
    process.execPath,
    [
      "--permission",
      `--allow-fs-read=${path.join(ROOT, "renderer")}`,
      `--allow-fs-read=${QPDF_PACKAGE}`,
      `--allow-fs-read=${script}`,
      ...extraRead.map((p) => `--allow-fs-read=${p}`),
      script,
    ],
    { env: {} as NodeJS.ProcessEnv, encoding: "utf8", timeout: 60_000 },
  );
  return { stdout: result.stdout.trim(), stderr: result.stderr, status: result.status };
}

describe("the process.binding shim", () => {
  it("answers 'constants' with Node's public fs constants", () => {
    const out = run(`
      import fs from "node:fs";
      const c = loader.constantsOnlyBinding("constants");
      console.log(JSON.stringify({ same: c.fs === fs.constants, rdonly: c.fs.O_RDONLY === fs.constants.O_RDONLY }));
    `);
    expect(JSON.parse(out.stdout)).toEqual({ same: true, rdonly: true });
  });

  it("refuses every other name with ERR_ACCESS_DENIED", () => {
    const out = run(`
      const names = ["fs", "process_wrap", "spawn_sync", "tcp_wrap", "natives", "buffer", "os", "Constants", ""];
      const codes = names.map((n) => { try { loader.constantsOnlyBinding(n); return "allowed"; } catch (e) { return e.code; } });
      console.log(JSON.stringify(codes));
    `);
    expect(JSON.parse(out.stdout)).toEqual(Array(9).fill("ERR_ACCESS_DENIED"));
  });

  it("puts the original process.binding back after the load, and qpdf runs", () => {
    const out = run(`
      const before = process.binding;
      const q = await loader.loadQpdf(${JSON.stringify(path.join(QPDF_PACKAGE, "dist"))});
      const restored = process.binding === before;
      let blocked;
      try { process.binding("constants"); blocked = "no"; } catch (e) { blocked = e.code; }
      const version = loader.runQpdf(q, ["--version"]);
      console.log(JSON.stringify({ restored, blocked, version, exitCode: process.exitCode ?? 0 }));
    `);
    // After the load, the permission model's own refusal is back in force.
    expect(JSON.parse(out.stdout)).toEqual({
      restored: true,
      blocked: "ERR_ACCESS_DENIED",
      version: 0,
      exitCode: 0,
    });
  });

  it("puts the original back when the load fails", () => {
    const broken = path.join(dir, "broken");
    rmSync(broken, { recursive: true, force: true });
    mkdirSync(broken);
    copyFileSync(path.join(QPDF_PACKAGE, "dist", "qpdf.js"), path.join(broken, "qpdf.js"));
    writeFileSync(path.join(broken, "qpdf.wasm"), "not the pinned wasm");
    const out = run(
      `
      const before = process.binding;
      let error;
      try { await loader.loadQpdf(${JSON.stringify(broken)}); } catch (e) { error = e.message; }
      console.log(JSON.stringify({ restored: process.binding === before, error }));
    `,
      [broken],
    );
    expect(JSON.parse(out.stdout)).toEqual({
      restored: true,
      error: "qpdf.wasm is not the pinned build",
    });
  });

  it("refuses a changed qpdf.js build before running it", () => {
    const changed = path.join(dir, "changed");
    mkdirSync(changed, { recursive: true });
    const source = readFileSync(path.join(QPDF_PACKAGE, "dist", "qpdf.js"));
    writeFileSync(
      path.join(changed, "qpdf.js"),
      Buffer.concat([source, Buffer.from("\n// changed\n")]),
    );
    copyFileSync(path.join(QPDF_PACKAGE, "dist", "qpdf.wasm"), path.join(changed, "qpdf.wasm"));
    const out = run(
      `
      let error;
      try { await loader.loadQpdf(${JSON.stringify(changed)}); } catch (e) { error = e.message; }
      console.log(JSON.stringify({ error }));
    `,
      [changed],
    );
    expect(JSON.parse(out.stdout)).toEqual({ error: "qpdf.js is not the pinned build" });
  });

  it("pins the hash of the installed qpdf.js", () => {
    const out = run(`
      import { createHash } from "node:crypto";
      import fs from "node:fs";
      const file = ${JSON.stringify(path.join(QPDF_PACKAGE, "dist", "qpdf.js"))};
      console.log(JSON.stringify({ pinned: createHash("sha256").update(fs.readFileSync(file)).digest("hex") === loader.QPDF_JS_SHA256 }));
    `);
    expect(JSON.parse(out.stdout)).toEqual({ pinned: true });
  });
});

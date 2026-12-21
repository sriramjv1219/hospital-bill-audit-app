/*
 * Loads the pinned qpdf build inside the renderer (document-intake code-generation Step 15; the
 * founder's decision of 2026-12-21; security-design section 7). qpdf.js is Emscripten output: its
 * file-mount set-up reads the file-open flags through `process.binding("constants")`, which Node's
 * permission model blocks. While qpdf.js loads, and only then, `process.binding` is replaced by
 * `constantsOnlyBinding`, which answers `"constants"` with Node's public `fs.constants` and refuses
 * every other name with ERR_ACCESS_DENIED; the original is put back as soon as the load ends,
 * whatever happens. It grants no file, process or native access. The renderer keeps running under
 * the same `--permission --allow-fs-read=<program folder>` flags. qpdf works only on its in-memory
 * file system: its host-folder mount (NODEFS) is never mounted.
 *
 * Before the source is run, its SHA-256 is checked against the pinned build's, so any change to
 * qpdf.js (a new release, a changed file) fails here and the shim is looked at again.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

/** SHA-256 of `dist/qpdf.js` in `@neslinesli93/qpdf-wasm` 0.3.1, as installed from the registry. */
export const QPDF_JS_SHA256 = "c0e8fe62e0c3385dd8cb5d6b613f74d87a4138a3a3343e2add45a067a14d0884";
/** SHA-256 of `dist/qpdf.wasm` in the same release. */
export const QPDF_WASM_SHA256 = "69a17eecb26ef73e6b853487500802b18523c7b453382de0063bb2d387edb6bd";

/** The parts of the Emscripten module the renderer uses. */
export interface QpdfModule {
  callMain(args: string[]): number;
  readonly FS: {
    writeFile(path: string, data: Uint8Array | string): void;
    readFile(path: string): Uint8Array;
    readdir(path: string): string[];
    unlink(path: string): void;
  };
}

/** The error the shim answers for any name but `"constants"`. */
export class BindingRefused extends Error {
  readonly code = "ERR_ACCESS_DENIED";
}

/** The stand-in for `process.binding` while qpdf.js loads: Node's public constants only. */
export function constantsOnlyBinding(name: string): { fs: typeof fs.constants } {
  if (name === "constants") return { fs: fs.constants };
  throw new BindingRefused(
    `process.binding is not available to qpdf (${String(name).slice(0, 40)})`,
  );
}

/** The installed qpdf build's folder (`dist/`), found from this program's own location. */
export function qpdfDir(from: string = import.meta.url): string {
  const require = createRequire(from);
  return path.join(path.dirname(require.resolve("@neslinesli93/qpdf-wasm/package.json")), "dist");
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

type Binding = (name: string) => unknown;

function silent(): void {}

/**
 * Loads a fresh qpdf module from `dir`. Throws when qpdf.js or qpdf.wasm is not the pinned build.
 * `process.binding` is the original function again when this returns or throws.
 */
export async function loadQpdf(dir: string = qpdfDir()): Promise<QpdfModule> {
  const file = path.join(dir, "qpdf.js");
  const source = fs.readFileSync(file);
  if (sha256(source) !== QPDF_JS_SHA256) throw new Error("qpdf.js is not the pinned build");
  const wasmBinary = fs.readFileSync(path.join(dir, "qpdf.wasm"));
  if (sha256(wasmBinary) !== QPDF_WASM_SHA256) throw new Error("qpdf.wasm is not the pinned build");
  const holder = { exports: {} as unknown };
  const proc = process as unknown as { binding: Binding };
  const original = proc.binding;
  // qpdf.js binds console.log and console.error once, as it loads: it is handed silent ones, so
  // nothing it prints ever reaches the renderer's standard output or error (R-02).
  const { log, error } = console;
  proc.binding = constantsOnlyBinding;
  console.log = silent;
  console.error = silent;
  try {
    // The pinned CommonJS build, checked above, run once with a `require` that resolves from it.
    new Function(
      "module",
      "exports",
      "require",
      "__filename",
      "__dirname",
      source.toString("utf8"),
    )(holder, holder.exports, createRequire(file), file, dir);
    const factory = holder.exports as (options: Record<string, unknown>) => Promise<QpdfModule>;
    return await factory({
      wasmBinary,
      // No standard input, output or error of its own (R-02), and no exit of the renderer.
      stdin: () => null,
      stdout: silent,
      stderr: silent,
      print: silent,
      printErr: silent,
      noExitRuntime: true,
    });
  } finally {
    proc.binding = original;
    console.log = log;
    console.error = error;
  }
}

/**
 * Runs one qpdf command. qpdf ends a command by throwing Emscripten's exit status and setting
 * `process.exitCode`; the status is answered and the renderer's own exit code is put back.
 */
export function runQpdf(q: QpdfModule, args: string[]): number {
  const before = process.exitCode;
  try {
    return q.callMain(args);
  } catch (error) {
    const status = (error as { status?: unknown })?.status;
    return typeof status === "number" ? status : -1;
  } finally {
    process.exitCode = before;
  }
}

// Shared helpers for the repository-check script tests (plan Step 4).
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const REPO_ROOT = path.resolve(__dirname, "../../../..");

/** Captures what a script's `main` would print. */
export function captureOutput() {
  const lines: { level: "log" | "error"; text: string }[] = [];
  return {
    out: {
      log: (text: string) => lines.push({ level: "log", text }),
      error: (text: string) => lines.push({ level: "error", text }),
    },
    errors: () => lines.filter((l) => l.level === "error").map((l) => l.text),
    logs: () => lines.filter((l) => l.level === "log").map((l) => l.text),
    all: () => lines.map((l) => l.text).join("\n"),
  };
}

/** A per-test temporary folder, removed by the returned cleanup. */
export async function makeTempDir() {
  const dir = await mkdtemp(path.join(os.tmpdir(), "hbc-checks-"));
  return { dir, cleanup: () => rm(dir, { recursive: true, force: true }) };
}

export async function writeJson(dir: string, name: string, value: unknown) {
  const file = path.join(dir, name);
  await writeFile(file, JSON.stringify(value), "utf8");
  return file;
}

/** Runs a script under scripts/ with real Node and returns its exit code and output. */
export function runScript(script: string, args: string[]) {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve) => {
    execFile(
      process.execPath,
      [path.join(REPO_ROOT, "scripts", script), ...args],
      { cwd: REPO_ROOT },
      (error, stdout, stderr) => {
        const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
        resolve({ code, stdout, stderr });
      },
    );
  });
}

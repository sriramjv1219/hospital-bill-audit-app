// The client-import build fixture (NFR7.6; security-design.md section 1): a client
// component that imports `contracts/server` must make `next build` fail on the
// `server-only` guard. The fixture is written, the build run, and the fixture removed,
// whatever happens.
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

/** Where the temporary client component is written, relative to the repository root. */
export const FIXTURE_DIR = path.join("app", "client-import-guard-fixture");

/** The temporary client component: a client page that imports server-only code. */
export const FIXTURE_SOURCE = `"use client";
// Temporary fixture written by scripts/check-client-import-guard.mjs; never committed.
import { ERROR_CODES } from "@/contracts/server/errors/registry";

export default function ClientImportGuardFixture() {
  return <p>{ERROR_CODES.length}</p>;
}
`;

/** Build output that shows the `server-only` guard stopped the build. */
export const GUARD_PATTERNS = [
  /(depends on|needs) "server-only"/i,
  /cannot be imported from a Client Component/i,
];

/**
 * What a build result means: `guarded` when the build failed on the server-only guard,
 * `not-guarded` when it succeeded, and `other-failure` when it failed for another reason
 * (which proves nothing about the guard).
 */
export function classifyBuild(exitCode, output) {
  if (exitCode === 0) return "not-guarded";
  const onGuard = GUARD_PATTERNS.some((pattern) => pattern.test(output));
  // The refusal must be traced to the fixture, not to something else in the build.
  const onFixture = output.includes("client-import-guard-fixture");
  return onGuard && onFixture ? "guarded" : "other-failure";
}

/**
 * Writes the fixture, runs the build, removes the fixture, and returns the exit code:
 * 0 when the guard held, 1 otherwise. `runBuild` resolves to `{ exitCode, output }`.
 *
 * @param {{
 *   root: string,
 *   runBuild: () => Promise<{ exitCode: number, output: string }>,
 *   out?: { log(text: string): void, error(text: string): void },
 * }} options
 */
export async function main({ root, runBuild, out = console }) {
  const dir = path.join(root, FIXTURE_DIR);
  await rm(dir, { recursive: true, force: true });
  let result;
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, "page.tsx"), FIXTURE_SOURCE);
    result = await runBuild();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  const verdict = classifyBuild(result.exitCode, result.output);
  if (verdict === "guarded") {
    out.log(
      "Client-import guard holds: a client component importing contracts/server fails the build.",
    );
    return 0;
  }
  if (verdict === "not-guarded") {
    out.error("A client component importing contracts/server built successfully (NFR7.6).");
  } else {
    out.error(
      "The build failed for a reason other than the server-only guard; the guard is unproven.",
    );
    out.error(result.output.split("\n").slice(-20).join("\n"));
  }
  return 1;
}

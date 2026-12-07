// Helpers for the accuracy-runner container test (plan Step 17; cicd-pipeline.md section 5). The
// image is ACCURACY_IMAGE (built by the accuracy-runner job) or built here once from the checkout,
// tagged `accuracy-runner:<HEAD commit>` with the launcher's own build arguments. Every run folder is
// made under a throwaway parent in the OS temp folder and set to mode 0777 (test only) so the
// image's nonroot user can write to it on a Linux runner. Synthetic bills only.
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildArgs, imageTag, isolationArgs } from "@/units/accuracy-runner/launcher/isolation";

export const REPO_ROOT = path.resolve(__dirname, "../../..");
/** Node's path in the distroless image, which has no shell. */
export const NODE_IN_IMAGE = "/nodejs/bin/node";

/** The commit the image is built from: `CODE_COMMIT` in CI, else the checkout's HEAD. */
export function codeCommit(): string {
  if (process.env.CODE_COMMIT) return process.env.CODE_COMMIT;
  const head = spawnSync("git", ["rev-parse", "HEAD"], { cwd: REPO_ROOT, encoding: "utf8" });
  return head.stdout.trim();
}

let built: string | undefined;

/** The image under test; builds `accuracy-runner:<commit>` once when ACCURACY_IMAGE is unset. */
export function accuracyImage(): string {
  if (process.env.ACCURACY_IMAGE) return process.env.ACCURACY_IMAGE;
  if (built) return built;
  const commit = codeCommit();
  const build = spawnSync("docker", buildArgs(REPO_ROOT, commit), {
    cwd: REPO_ROOT,
    stdio: "inherit",
    timeout: 30 * 60_000,
  });
  if (build.status !== 0) throw new Error("accuracy-runner image build failed");
  built = imageTag(commit);
  return built;
}

/** A throwaway parent folder under the OS temp folder, by its real path. */
export function tempParent(prefix: string): string {
  return realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix)));
}

/** A run folder under `parent`, writable by the image's nonroot user (test only, 0777). */
export function runFolder(parent: string, runId: string): string {
  const dir = path.join(parent, "runs", runId);
  mkdirSync(dir, { recursive: true });
  chmodSync(dir, 0o777);
  return dir;
}

export interface Mounts {
  readonly testSet: string;
  readonly snapshot: string;
  readonly runDir: string;
  readonly runId: string;
}

/** `docker run` with the launcher's isolation arguments and `node -e <script>` as the probe. */
export function probe(
  image: string,
  mounts: Mounts,
  script: string,
): { status: number | null; stdout: string } {
  const run = spawnSync(
    "docker",
    ["run", ...isolationArgs(mounts), "--entrypoint", NODE_IN_IMAGE, image, "-e", script],
    { encoding: "utf8", timeout: 120_000 },
  );
  return { status: run.status, stdout: run.stdout ?? "" };
}

/** The real runner in the container with the launcher's isolation arguments. */
export function runRunner(
  image: string,
  mounts: Mounts,
  commit: string,
): { status: number | null; stdout: string } {
  const run = spawnSync(
    "docker",
    [
      "run",
      ...isolationArgs(mounts),
      image,
      "--run-id",
      mounts.runId,
      "--commit",
      commit,
      "--clean",
      "false",
    ],
    { encoding: "utf8", timeout: 30 * 60_000, maxBuffer: 64 * 1024 * 1024 },
  );
  return { status: run.status, stdout: run.stdout ?? "" };
}

/**
 * Removes what the image's nonroot user wrote inside each run folder under `runsDir` (test only).
 * On a Linux runner those files belong to that user, so the test's own user cannot delete them and
 * the temp parent could not be removed. The same user inside the image can. Docker Desktop on the
 * Mac maps ownership, so this matters only in CI. No network; nothing else is mounted.
 */
export function clearContainerFiles(image: string, runsDir: string): void {
  if (!existsSync(runsDir)) return;
  const script =
    "const fs=require('fs'),p=require('path');" +
    "for(const r of fs.readdirSync('/runs'))" +
    "for(const e of fs.readdirSync(p.join('/runs',r)))" +
    "fs.rmSync(p.join('/runs',r,e),{recursive:true,force:true})";
  const run = spawnSync(
    "docker",
    [
      "run",
      "--rm",
      "--network",
      "none",
      "--mount",
      `type=bind,src=${runsDir},dst=/runs`,
      "--entrypoint",
      NODE_IN_IMAGE,
      image,
      "-e",
      script,
    ],
    { encoding: "utf8", timeout: 120_000 },
  );
  if (run.status !== 0) {
    throw new Error(`clearing the container's files failed: ${run.stderr ?? ""}`);
  }
}

/** Container IDs still carrying the run label, removed or not. */
export function labelled(runId: string): string[] {
  const ps = spawnSync("docker", ["ps", "-a", "-q", "--filter", `label=accuracy-run=${runId}`], {
    encoding: "utf8",
  });
  return ps.stdout.split("\n").filter(Boolean);
}

/** Every file under `dir` whose bytes contain `marker`. */
export function filesHolding(dir: string, marker: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const full = path.join(entry.parentPath, entry.name);
    if (readFileSync(full).includes(marker)) found.push(full);
  }
  return found;
}

// The renderer tests' harness (code-generation Step 16): the built bundle through the child-process
// transport, and the skip-or-fail rule for the isolation forms.
import { existsSync } from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { RendererPool } from "@/units/test-set-quality/render/pool";
import {
  ChildProcessTransport,
  defaultChildTransportOptions,
} from "@/units/test-set-quality/render/transports/childProcessTransport";

export const BUNDLE = path.join(process.cwd(), "renderer", "dist", "renderer.mjs");

/** True in CI's renderer-checks job, where every skip is a failure. */
export const ISOLATION_REQUIRED = process.env.RENDERER_ISOLATION_REQUIRED === "1";

/** A request ID of the renderer protocol. */
export function requestId(n: number): string {
  return `req_${String(n).padStart(22, "0")}`;
}

/** A pool over the child-process transport of the built bundle. */
export function childPool(options: { pageLimitMs?: number; warm?: number } = {}): RendererPool {
  return new RendererPool({
    transport: new ChildProcessTransport(defaultChildTransportOptions()),
    warm: options.warm ?? 0,
    ...(options.pageLimitMs ? { pageLimitMs: options.pageLimitMs } : {}),
  });
}

/**
 * `describe` that runs only when `available` names no missing need; otherwise it skips with the
 * reason, or fails when RENDERER_ISOLATION_REQUIRED=1.
 */
export function describeIf(name: string, missing: string | undefined, body: () => void): void {
  if (!missing) describe(name, body);
  else if (ISOLATION_REQUIRED) {
    describe(name, () => {
      it(`needs ${missing}`, () => {
        throw new Error(`RENDERER_ISOLATION_REQUIRED=1 but ${missing}`);
      });
    });
  } else describe.skip(`${name} (skipped: ${missing})`, body);
}

/** What is missing for the bundle tests, if anything. */
export function bundleMissing(): string | undefined {
  return existsSync(BUNDLE)
    ? undefined
    : "the renderer bundle is not built (run npm run renderer:build)";
}

/** What is missing for the container tests, if anything. */
export function dockerMissing(): string | undefined {
  if (bundleMissing()) return bundleMissing();
  const info = spawnSync("docker", ["info", "--format", "{{.ServerVersion}}"], {
    encoding: "utf8",
  });
  return info.status === 0 ? undefined : "Docker is not available";
}

/** What is missing for the launcher tests, if anything. */
export function launcherMissing(): string | undefined {
  if (process.platform !== "linux") return "the systemd launcher needs Linux with systemd";
  const active = spawnSync("systemctl", ["is-active", "hbc-renderer.socket"], { encoding: "utf8" });
  if (active.status !== 0)
    return "the launcher units are not installed (sudo renderer/launcher/install.sh)";
  return existsSync("/run/hbc-renderer.sock") ? undefined : "the launcher socket is missing";
}

/** The settings every renderer container runs with (infrastructure-specification "The renderer"). */
export const CONTAINER_FLAGS = [
  "--rm",
  "-i",
  "--network",
  "none",
  "--memory",
  "1g",
  "--memory-swap",
  "1g",
  "--read-only",
  "--cap-drop",
  "ALL",
  "--pids-limit",
  "64",
  "--security-opt",
  "no-new-privileges",
] as const;

/** The image the container tests use; built once by `ensureImage`. */
export const IMAGE = process.env.RENDERER_IMAGE ?? "hbc-renderer:test";

/** Builds the image from renderer/Dockerfile unless RENDERER_IMAGE names one already loaded. */
export function ensureImage(): void {
  if (process.env.RENDERER_IMAGE) return;
  const built = spawnSync(
    "docker",
    ["build", "-q", "-f", "renderer/Dockerfile", "-t", IMAGE, "."],
    {
      encoding: "utf8",
    },
  );
  if (built.status !== 0) throw new Error(`docker build failed: ${built.stderr.slice(0, 500)}`);
}

/** Runs node inside the image, with the renderer's own flags, on a probe script. */
export function probe(script: string): { status: number | null; stdout: string; stderr: string } {
  const run = spawnSync(
    "docker",
    [
      "run",
      ...CONTAINER_FLAGS,
      "--entrypoint",
      "/nodejs/bin/node",
      IMAGE,
      "--permission",
      "--allow-fs-read=/app",
      "--allow-addons",
      "--max-old-space-size=512",
      "-e",
      script,
    ],
    { encoding: "utf8", timeout: 60_000 },
  );
  return { status: run.status, stdout: run.stdout, stderr: run.stderr };
}

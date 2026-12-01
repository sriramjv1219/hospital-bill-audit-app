// Docker availability for the reader test environment. Locally a missing Docker skips the
// reader tests with a clear message; in CI (`CI` set) it fails, so the required
// `reader-checks` job can never pass without running them (plan Step 2).
import { spawnSync } from "node:child_process";

/** True when a Docker daemon answers. */
export function dockerAvailable(): boolean {
  const info = spawnSync("docker", ["info", "--format", "{{.ServerVersion}}"], {
    encoding: "utf8",
    timeout: 20_000,
  });
  return info.status === 0 && info.stdout.trim().length > 0;
}

/** The reason the reader tests do not run here, or undefined when Docker is present. */
export function dockerSkipReason(): string | undefined {
  if (dockerAvailable()) return undefined;
  if (process.env.CI) {
    throw new Error("reader tests: Docker is required in CI and was not found");
  }
  return "reader tests skipped: Docker is not available on this machine (they run in CI)";
}

/** `describe`, or `describe.skip` with the reason printed once, when Docker is absent. */
export function describeWithDocker(name: string, body: () => void): void {
  const reason = dockerSkipReason();
  if (reason) {
    console.warn(reason);
    describe.skip(name, body);
    return;
  }
  describe(name, body);
}

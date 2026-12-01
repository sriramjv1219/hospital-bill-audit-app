// The reader image under test: READER_IMAGE (built by the reader-checks job), or built here
// once when unset. Synthetic pages only.
import { spawnSync } from "node:child_process";
import path from "node:path";

export const REPO_ROOT = path.resolve(__dirname, "../..");

let built: string | undefined;

/** The image tag to test, building `hbc-reader:local` from reader/Dockerfile when needed. */
export function readerImage(): string {
  if (process.env.READER_IMAGE) return process.env.READER_IMAGE;
  if (built) return built;
  const build = spawnSync(
    "docker",
    ["build", "-f", "reader/Dockerfile", "-t", "hbc-reader:local", "."],
    {
      cwd: REPO_ROOT,
      stdio: "inherit",
      timeout: 20 * 60_000,
    },
  );
  if (build.status !== 0) throw new Error("reader image build failed");
  built = "hbc-reader:local";
  return built;
}

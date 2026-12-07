import { realpath } from "node:fs/promises";
import path from "node:path";

/*
 * Keeping the test set and the output out of the repository (security-design.md section 2.4; plan
 * Step 11). Paths are resolved to their real locations, following links, and a folder that is the
 * repository, inside it or above it is refused. The launcher's check is the one that counts: inside
 * the container the runner sees only `/test-set`.
 */

/** True when `inner` is `outer` or lies inside it. */
function within(outer: string, inner: string): boolean {
  const relative = path.relative(outer, inner);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/** True when `folder` is the repository, inside it, or above it (both real paths). */
export function overlapsRepository(folder: string, repoRoot: string): boolean {
  return within(repoRoot, folder) || within(folder, repoRoot);
}

/** The real path of `p`, or undefined when it does not exist. */
export async function realPathOf(p: string): Promise<string | undefined> {
  try {
    return await realpath(path.resolve(p));
  } catch {
    return undefined;
  }
}

/**
 * Resolves `folder` and refuses it when it is missing or overlaps the repository. A `--mount`
 * value cannot hold a comma, so a path with one is refused too.
 */
export async function safeFolder(folder: string, repoRoot: string): Promise<string | undefined> {
  const real = await realPathOf(folder);
  const repo = await realPathOf(repoRoot);
  if (!real || !repo || real.includes(",")) return undefined;
  return overlapsRepository(real, repo) ? undefined : real;
}

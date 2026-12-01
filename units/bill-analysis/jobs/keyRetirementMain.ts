import "server-only";
import type { ConfigEnv } from "@/contracts/server/config/runtimeConfig";

/**
 * The key-retirement entry point (`npm run job:key-retirement`), run by the host's scheduler
 * every 10 minutes under its own identity (Infrastructure Design section 4).
 *
 * It needs the shared session store's key-usage index and a secret store it may delete keys
 * from. Both are chosen with hosting (OQ2): the in-memory store of one process knows nothing of
 * another process's readings, so retiring against it could destroy a key still in use. Until
 * the real clients exist this entry point refuses to run and exits non-zero, by design.
 */
export function keyRetirementMain(env: ConfigEnv = process.env): number {
  void env;
  console.error(
    "key-retirement: refused: no shared session store or deletable secret store is configured " +
      "(chosen with hosting); nothing was destroyed",
  );
  return 2;
}

if (process.argv[1] && /keyRetirementMain\.ts$/.test(process.argv[1])) {
  process.exitCode = keyRetirementMain();
}

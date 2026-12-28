// The session store a process uses, by build profile (Q3 A; code-generation Step 25): the in-memory
// store in `test`, `skeleton` and `reader-test`, and PostgreSQL elsewhere, built from the process's
// own credential. `launch` never gets the in-memory store. Only the app process's store is built
// here; the worker's composition (Group 3) builds its own from the worker client.
import "@/units/session-privacy/boundary";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import type { SessionClock } from "@/units/session-privacy/boundary";
import type { SessionPrivacyConfig } from "@/units/session-privacy/config";
import type { SessionPrivacySettings } from "@/units/session-privacy/settings";
import { InMemorySessionStore } from "@/units/session-privacy/store/inMemoryStore";
import { createAppSessionPool } from "@/units/session-privacy/store/pg/appClient";
import { PgSessionStore } from "@/units/session-privacy/store/pg/pgStore";
import type { SessionStore, StoreFault } from "@/units/session-privacy/store/store";

/** The profiles that run the in-memory session store (Q3 A). */
export const IN_MEMORY_PROFILES: readonly SessionPrivacyConfig["profile"][] = [
  "test",
  "skeleton",
  "reader-test",
];

/** True when `profile` runs the in-memory store. */
export const usesInMemoryStore = (profile: SessionPrivacyConfig["profile"]): boolean =>
  IN_MEMORY_PROFILES.includes(profile);

/** Builds the app process's session store for its configuration. */
export function sessionStoreFor(
  config: SessionPrivacyConfig,
  options: {
    readonly clock: SessionClock;
    readonly settings: SessionPrivacySettings;
    /** Test hook for the in-memory store. */
    readonly fault?: StoreFault;
  },
): Result<SessionStore> {
  if (usesInMemoryStore(config.profile)) {
    return ok(
      new InMemorySessionStore({
        clock: options.clock,
        settings: options.settings,
        ...(options.fault ? { fault: options.fault } : {}),
      }),
    );
  }
  if (config.process !== "app") {
    return fail("VALIDATION_FAILED", "only the app process's session store is built here");
  }
  const pool = createAppSessionPool(config);
  if (!pool.ok) return pool;
  return ok(new PgSessionStore({ pool: pool.value }));
}

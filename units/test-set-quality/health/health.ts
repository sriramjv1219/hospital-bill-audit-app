import "@/units/test-set-quality/boundary";
import { log } from "@/contracts/server/log/logger";
import type { TestSetClock } from "@/units/test-set-quality/boundary";
import { HEALTH_PROBE_KEY } from "@/units/test-set-quality/files/keys";
import type { ObjectStore } from "@/units/test-set-quality/files/objectStore";
import type { TestSetStore } from "@/units/test-set-quality/store/store";

/*
 * The test-set health check (code-generation Step 22; NFR18.1; monitoring-design): `SELECT 1` as the
 * app role and a read of `health/probe`, each with a 1 s limit, worked out at most once every 30
 * seconds per process. No session, no `authorize`, no access-log entry, and nothing but `ok` or
 * `degraded` in the answer.
 */

/** The answer of the health route. */
export type HealthStatus = "ok" | "degraded";

/** How long one answer is reused, and the limit of each probe. */
export const HEALTH_CACHE_MS = 30_000;
export const HEALTH_PROBE_LIMIT_MS = 1_000;

/** What the check reads. */
export interface HealthDeps {
  readonly store: TestSetStore;
  readonly files: ObjectStore;
  readonly clock: TestSetClock;
  readonly storeClosed?: boolean;
  readonly probeLimitMs?: number;
}

async function within<T>(work: Promise<T>, limitMs: number): Promise<T | "timeout"> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">((resolve) => {
    timer = setTimeout(() => resolve("timeout"), limitMs);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** The per-process health check, cached for 30 seconds; concurrent callers share one probe. */
export class HealthCheck {
  private cached?: { readonly at: number; readonly status: HealthStatus };
  private running?: Promise<HealthStatus>;

  constructor(private readonly deps: HealthDeps) {}

  async status(): Promise<HealthStatus> {
    if (this.deps.storeClosed) return "degraded";
    const now = this.deps.clock.now();
    if (this.cached && now - this.cached.at < HEALTH_CACHE_MS) return this.cached.status;
    this.running ??= this.probe().finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private async probe(): Promise<HealthStatus> {
    const limit = this.deps.probeLimitMs ?? HEALTH_PROBE_LIMIT_MS;
    const [db, file] = await Promise.all([
      within(
        this.deps.store.ping().catch(() => ({ ok: false as const })),
        limit,
      ),
      within(
        this.deps.files.exists(HEALTH_PROBE_KEY).catch(() => ({ ok: false as const })),
        limit,
      ),
    ]);
    const healthy =
      db !== "timeout" && db.ok && file !== "timeout" && file.ok && file.value === true;
    const status: HealthStatus = healthy ? "ok" : "degraded";
    this.cached = { at: this.deps.clock.now(), status };
    log("test-set.health", { testSetOutcome: status });
    return status;
  }
}

// session-privacy as the worker and the operator commands run it (code-generation Step 33;
// security-design section 2; logical-components section 4; infrastructure-specification "Credentials
// per process"; NFR7.2, NFR7.10). The app's `storeFor` builds only the app's store; the worker
// builds its own here, from its own credential: the `session_privacy_worker` pool, the PostgreSQL
// session store on it, and each owner schema's `remove_expired()` on the same pool. The unit is
// composed with the peers the worker composition hands in (case-processing, feedback-insights and
// every owner, through their contracts interfaces).
//
// The app never imports this file (eslint.config.mjs): only the worker composition, the operator
// commands and the tests do, so the app's bundle never holds the worker's role.
import "@/units/session-privacy/boundary";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import type { SessionClock, Sleep } from "@/units/session-privacy/boundary";
import type { SessionPrivacyConfig } from "@/units/session-privacy/config";
import {
  createSessionPrivacy,
  type SessionPrivacyPeers,
  type SessionPrivacyUnit,
  type SweepRunReport,
} from "@/units/session-privacy";
import { PgSessionStore } from "@/units/session-privacy/store/pg/pgStore";
import {
  createWorkerSessionPool,
  pgExpiredRowRemover,
} from "@/units/session-privacy/store/pg/workerClient";
import { OWNER_SCHEMAS } from "@/units/session-privacy/sweep/housekeeping";

/** What the worker's parts are built with. */
export interface WorkerPartsOptions {
  /** A `worker` or `operator` configuration with the worker credential. */
  readonly config: SessionPrivacyConfig;
  readonly peers: SessionPrivacyPeers;
  /** The owner schemas whose `remove_expired()` the sweep calls; every registered one by default. */
  readonly ownerSchemas?: readonly string[];
  /** The worker's own stop signal (the host's stop, NFR3.13). */
  readonly stopSignal?: AbortSignal;
  readonly clock?: SessionClock;
  readonly sleep?: Sleep;
  /** Test hooks: the throwaway server only (a plain connection, a longer connection wait). */
  readonly pool?: {
    readonly allowPlainConnection?: boolean;
    readonly connectWaitMs?: number;
    readonly max?: number;
  };
  readonly onSweepReport?: (report: SweepRunReport) => void;
}

/** The worker's session-privacy: the unit on the worker's store, and how to close its pool. */
export interface WorkerParts {
  readonly unit: SessionPrivacyUnit;
  readonly store: PgSessionStore;
  close(): Promise<void>;
}

/** Builds the worker's session-privacy on PostgreSQL. Refuses the app process and the in-memory store. */
export function createWorkerSessionPrivacy(options: WorkerPartsOptions): Result<WorkerParts> {
  const { config } = options;
  if (config.process === "app") return fail("VALIDATION_FAILED", "not the worker process");
  const pool = createWorkerSessionPool(config, options.pool ?? {});
  if (!pool.ok) return pool;
  const store = new PgSessionStore({ pool: pool.value });
  let removers;
  try {
    removers = (options.ownerSchemas ?? OWNER_SCHEMAS).map((schema) =>
      pgExpiredRowRemover(pool.value, schema),
    );
  } catch {
    void pool.value.pool.end();
    return fail("VALIDATION_FAILED", "an owner schema name is not in the expected form");
  }
  const unit = createSessionPrivacy({
    config,
    peers: options.peers,
    // The worker records no answer, so it knows no text version (it never needs one).
    isKnownText: () => false,
    store,
    removers,
    ...(options.stopSignal ? { stopSignal: options.stopSignal } : {}),
    ...(options.clock ? { clock: options.clock } : {}),
    ...(options.sleep ? { sleep: options.sleep } : {}),
    ...(options.onSweepReport ? { onSweepReport: options.onSweepReport } : {}),
  });
  return ok({
    unit,
    store,
    close: async () => {
      await pool.value.pool.end();
    },
  });
}

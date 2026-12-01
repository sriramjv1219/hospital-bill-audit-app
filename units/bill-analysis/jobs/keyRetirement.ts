import "server-only";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import type { KeyUsage } from "@/units/bill-analysis/vault/keyRing";
import {
  currentKeyAt,
  retiredSince,
  type SecretStoreKeyAdmin,
} from "@/units/bill-analysis/vault/secretStore";

/** A retired key is kept at least this long after it is retired (CN-IF1). */
export const RETIRED_KEY_GRACE_MS = 24 * 60 * 60 * 1000;
/** The host's scheduler starts the job this often (Infrastructure Design section 4). */
export const KEY_RETIREMENT_INTERVAL_MS = 10 * 60 * 1000;

/** What the key-retirement job is built with: the only identity with delete rights on keys. */
export interface KeyRetirementDeps {
  readonly secretStore: SecretStoreKeyAdmin;
  readonly usage: KeyUsage;
  readonly now?: () => number;
}

/** The outcome of one run. */
export interface KeyRetirementRun {
  readonly destroyed: number;
  readonly kept: number;
  readonly skipped: boolean;
}

/**
 * The key-retirement job (Infrastructure Design section 4 and R-11; change note CN-IF1). It runs
 * as its own process under its own identity, never inside the worker. A key is retired once a
 * newer key has become current (the secret store's activation times); it is destroyed only when
 * it has been retired for at least 24 hours and the key-usage index has no entry for it. The
 * current key and keys not yet active are never destroyed. A run that starts while the previous
 * one is still going is skipped.
 */
export class KeyRetirementJob {
  private running = false;
  private readonly now: () => number;

  constructor(private readonly deps: KeyRetirementDeps) {
    this.now = deps.now ?? Date.now;
  }

  async run(): Promise<Result<KeyRetirementRun>> {
    if (this.running) {
      log("scheduled-job.skipped", { count: 0 });
      return ok({ destroyed: 0, kept: 0, skipped: true });
    }
    this.running = true;
    try {
      return await this.retire();
    } finally {
      this.running = false;
    }
  }

  private async retire(): Promise<Result<KeyRetirementRun>> {
    const listed = await this.deps.secretStore.listIdentifierKeys();
    if (!listed.ok) return listed;
    const now = this.now();
    const current = currentKeyAt(listed.value, now);
    if (!current) return fail("INTERNAL", "no current identifier key");
    let destroyed = 0;
    let kept = 0;
    for (const key of listed.value) {
      if (key.keyId === current.keyId) {
        kept += 1;
        continue;
      }
      const since = retiredSince(key, listed.value, now);
      if (since === undefined || now - since < RETIRED_KEY_GRACE_MS) {
        kept += 1;
        continue;
      }
      const unused = await this.deps.usage.isKeyUnused(key.keyId);
      if (!unused.ok) return unused;
      if (!unused.value) {
        kept += 1;
        continue;
      }
      const gone = await this.deps.secretStore.destroyIdentifierKey(key.keyId);
      if (!gone.ok) return gone;
      destroyed += 1;
      log("key-retirement.key-destroyed", { count: 1 });
    }
    log("key-retirement.ran", { count: destroyed });
    return ok({ destroyed, kept, skipped: false });
  }
}

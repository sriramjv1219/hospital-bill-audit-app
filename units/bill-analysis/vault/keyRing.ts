import "server-only";
import { webcrypto } from "node:crypto";
import type { Result } from "@/contracts/types/errors";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import {
  currentKeyAt,
  retiredSince,
  type IdentifierKeyRecord,
  type SecretStoreReader,
} from "@/units/bill-analysis/vault/secretStore";

/** Every process reloads the key set this often (security-design.md section 3). */
export const KEY_RELOAD_INTERVAL_MS = 10 * 60 * 1000;

/** Answers whether any stored reading still carries a key (the store's key-usage index). */
export interface KeyUsage {
  isKeyUnused(keyId: string): Promise<Result<boolean>>;
}

/** What a key ring is built with. */
export interface KeyRingDeps {
  readonly secretStore: SecretStoreReader;
  readonly usage: KeyUsage;
  readonly now?: () => number;
  readonly reloadIntervalMs?: number;
}

interface HeldKey {
  readonly keyId: string;
  /** Imported once; WebCrypto imports are asynchronous, so the ring holds the promise. */
  readonly key: Promise<webcrypto.CryptoKey>;
}

function importKey(record: IdentifierKeyRecord): HeldKey {
  const key = webcrypto.subtle.importKey("raw", record.material, "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
  key.catch(() => undefined); // a failed import surfaces where the key is used, as INTERNAL
  return { keyId: record.keyId, key };
}

/**
 * The identifier key ring (security-design.md section 3; CN-IF1). At start-up it loads the
 * current key, every retired key still in use and every published key not yet active; it
 * refuses to start without a current key, so nothing is ever stored unsealed (NFR7.2). It
 * reloads every 10 minutes and never destroys a key: only the key-retirement process may.
 */
export class KeyRing {
  private held = new Map<string, HeldKey>();
  private currentId: string | undefined;
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly now: () => number;

  private constructor(private readonly deps: KeyRingDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** Loads the key set; `INTERNAL` ("no current identifier key") stops start-up. */
  static async start(deps: KeyRingDeps): Promise<Result<KeyRing>> {
    const ring = new KeyRing(deps);
    const loaded = await ring.reload();
    if (!loaded.ok) return loaded;
    return ok(ring);
  }

  /**
   * Starts from keys already in hand (the throwaway key of the skeleton and the code tests),
   * synchronously, so a container can refuse to start at once without a current key. Retired
   * keys are kept until the first reload asks the key-usage index.
   */
  static fromKeys(keys: readonly IdentifierKeyRecord[], deps: KeyRingDeps): Result<KeyRing> {
    const ring = new KeyRing(deps);
    const current = currentKeyAt(keys, ring.now());
    if (!current) return fail("INTERNAL", "no current identifier key");
    for (const record of keys) ring.held.set(record.keyId, importKey(record));
    ring.currentId = current.keyId;
    return ok(ring);
  }

  /** Reloads the key set; keeps the keys already held when the secret store does not answer. */
  async reload(): Promise<Result<void>> {
    const listed = await this.deps.secretStore.listIdentifierKeys();
    if (!listed.ok) {
      log("key-ring.reload-failed", { code: listed.error.code });
      return this.currentId ? okVoid() : fail("INTERNAL", "no current identifier key");
    }
    const now = this.now();
    const current = currentKeyAt(listed.value, now);
    if (!current) {
      log("key-ring.reload-failed", { code: "NOT_FOUND" });
      return fail("INTERNAL", "no current identifier key");
    }
    const next = new Map<string, HeldKey>();
    for (const record of listed.value) {
      const keep = await this.shouldHold(record, listed.value, now, current.keyId);
      if (!keep.ok) return keep;
      if (keep.value) next.set(record.keyId, this.held.get(record.keyId) ?? importKey(record));
    }
    this.held = next;
    this.currentId = current.keyId;
    log("key-ring.reloaded", { count: next.size });
    return okVoid();
  }

  private async shouldHold(
    record: IdentifierKeyRecord,
    all: readonly IdentifierKeyRecord[],
    now: number,
    currentId: string,
  ): Promise<Result<boolean>> {
    if (record.keyId === currentId) return ok(true);
    if (Date.parse(record.activatesAt) > now) return ok(true); // published, not yet active
    if (retiredSince(record, all, now) === undefined) return ok(true);
    const unused = await this.deps.usage.isKeyUnused(record.keyId);
    if (!unused.ok) return ok(true); // when in doubt keep it: a held key is never lost
    return ok(!unused.value);
  }

  /** Starts the 10-minute reload; the timer never keeps the process alive. */
  startReloading(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.reload();
    }, this.deps.reloadIntervalMs ?? KEY_RELOAD_INTERVAL_MS);
    this.timer.unref?.();
  }

  stopReloading(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** The key used for sealing now. */
  current(): HeldKey {
    const held = this.currentId ? this.held.get(this.currentId) : undefined;
    if (!held) throw new Error("key ring has no current key");
    return held;
  }

  /** A held key by ID, for opening. */
  find(keyId: string): Promise<webcrypto.CryptoKey> | undefined {
    return this.held.get(keyId)?.key;
  }

  /** The IDs of the keys held now (tests). */
  heldKeyIds(): string[] {
    return [...this.held.keys()].sort();
  }
}

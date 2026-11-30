import "server-only";
import { webcrypto } from "node:crypto";
import { z } from "zod";
import type { Result } from "@/contracts/types/errors";
import type { ConfigEnv } from "@/contracts/server/config/runtimeConfig";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import { instant } from "@/contracts/server/schemas/primitives";
import { KeyId } from "@/units/bill-analysis/model/reading";

/**
 * One identifier key as the secret store holds it (security-design.md section 3; CN-IF1).
 * `activatesAt` is when sealing switches to it: it is published 24 hours before, so every
 * process holds it first. The current key is the one that activated last; a key is retired
 * from the moment a newer key activates.
 */
export interface IdentifierKeyRecord {
  readonly keyId: string;
  /** 32 bytes of AES-256 key material. */
  readonly material: Uint8Array;
  readonly activatesAt: string;
}

/** What the app and worker identities may do: read keys only (Infrastructure Design R-11). */
export interface SecretStoreReader {
  listIdentifierKeys(): Promise<Result<IdentifierKeyRecord[]>>;
}

/** What only the key-retirement identity may do: also destroy a key (CN-IF1). */
export interface SecretStoreKeyAdmin extends SecretStoreReader {
  destroyIdentifierKey(keyId: string): Promise<Result<void>>;
}

const KEY_BYTES = 32;

const EnvKeys = z
  .array(
    z.strictObject({
      keyId: KeyId,
      key: z.string().regex(/^[A-Za-z0-9+/_-]+={0,2}$/),
      activatesAt: instant,
    }),
  )
  .min(1)
  .max(20);

function decodeKey(text: string): Uint8Array | undefined {
  const bytes = new Uint8Array(
    Buffer.from(text, text.includes("-") || text.includes("_") ? "base64url" : "base64"),
  );
  return bytes.byteLength === KEY_BYTES ? bytes : undefined;
}

/**
 * The local secret store: reads the key set from `IDENTIFIER_KEYS`, a JSON list of
 * `{ keyId, key (base64, 32 bytes), activatesAt }`. For local development and the skeleton
 * only; the real store is the platform's secret store, chosen with hosting (OQ2). It can
 * never destroy a key. Nothing secret is ever committed: `.env.example` holds a placeholder.
 */
export class EnvSecretStore implements SecretStoreReader {
  constructor(private readonly env: ConfigEnv = process.env) {}

  async listIdentifierKeys(): Promise<Result<IdentifierKeyRecord[]>> {
    const raw = this.env.IDENTIFIER_KEYS;
    if (!raw) return fail("NOT_FOUND", "no identifier keys are configured");
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return fail("VALIDATION_FAILED", "identifier keys are not valid JSON");
    }
    const keys = EnvKeys.safeParse(parsed);
    if (!keys.success) return fail("VALIDATION_FAILED", "identifier keys do not match their shape");
    const records: IdentifierKeyRecord[] = [];
    for (const entry of keys.data) {
      const material = decodeKey(entry.key);
      if (!material) return fail("VALIDATION_FAILED", "an identifier key is not 32 bytes");
      records.push({ keyId: entry.keyId, material, activatesAt: entry.activatesAt });
    }
    return ok(records);
  }
}

/** An in-memory secret store for the code tests, with throwaway keys generated in the test. */
export class InMemorySecretStore implements SecretStoreKeyAdmin {
  private readonly keys = new Map<string, IdentifierKeyRecord>();
  /** Set to make the next list call fail (tests of reload failures). */
  failNextList = false;

  constructor(initial: readonly IdentifierKeyRecord[] = []) {
    for (const key of initial) this.keys.set(key.keyId, key);
  }

  /** Publishes a key (rotation publishes it 24 hours before it activates). */
  publish(key: IdentifierKeyRecord): void {
    this.keys.set(key.keyId, key);
  }

  async listIdentifierKeys(): Promise<Result<IdentifierKeyRecord[]>> {
    if (this.failNextList) {
      this.failNextList = false;
      return fail("STORE_UNAVAILABLE", "secret store did not answer");
    }
    return ok([...this.keys.values()]);
  }

  async destroyIdentifierKey(keyId: string): Promise<Result<void>> {
    if (!this.keys.delete(keyId)) return fail("NOT_FOUND", "no such key");
    return okVoid();
  }

  keyIds(): string[] {
    return [...this.keys.keys()].sort();
  }
}

/** The key that is current at `now`: the one that activated last, or none. */
export function currentKeyAt(
  keys: readonly IdentifierKeyRecord[],
  now: number,
): IdentifierKeyRecord | undefined {
  return [...keys]
    .filter((key) => Date.parse(key.activatesAt) <= now)
    .sort(
      (a, b) =>
        Date.parse(b.activatesAt) - Date.parse(a.activatesAt) || b.keyId.localeCompare(a.keyId),
    )[0];
}

/**
 * When `key` was retired: the activation time of the next key that activated after it, or
 * undefined while it is current or not yet active (CN-IF1).
 */
export function retiredSince(
  key: IdentifierKeyRecord,
  keys: readonly IdentifierKeyRecord[],
  now: number,
): number | undefined {
  const own = Date.parse(key.activatesAt);
  const newer = keys
    .map((k) => Date.parse(k.activatesAt))
    .filter((at) => at > own && at <= now)
    .sort((a, b) => a - b);
  return newer[0];
}

/**
 * A throwaway key set generated at start-up for the skeleton, the code tests and the reader
 * test environment (synthetic bills only): one fresh random key, active from now, never written
 * anywhere (team.md: no key is ever committed).
 */
export function throwawayKeys(now: number = Date.now()): IdentifierKeyRecord[] {
  return [
    {
      keyId: "key_throwaway",
      material: webcrypto.getRandomValues(new Uint8Array(KEY_BYTES)),
      activatesAt: new Date(now - 1000).toISOString().replace(/\.\d{3}Z$/, "Z"),
    },
  ];
}

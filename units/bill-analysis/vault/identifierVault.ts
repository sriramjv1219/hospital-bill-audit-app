import "server-only";
import { webcrypto } from "node:crypto";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import type { RestrictedField, SealedValue } from "@/units/bill-analysis/model/reading";
import type { KeyRing } from "@/units/bill-analysis/vault/keyRing";

/** The nonce length: 96 bits (TS-3). */
const NONCE_BYTES = 12;

/** The additional data bound into a sealed value: its session and field (security-design.md section 3). */
export function associatedData(sessionId: SessionId, field: RestrictedField): Uint8Array {
  return new TextEncoder().encode(`bill-analysis/v1\u0000${sessionId}\u0000${field}`);
}

const toBase64url = (bytes: ArrayBuffer | Uint8Array) =>
  Buffer.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)).toString("base64url");

/**
 * Seals the six restricted values before a page reading is stored (NFR7.2, BR1.7): AES-256-GCM
 * under the ring's current key, a fresh random 96-bit nonce per value, and the session ID and
 * field name as additional data, so a sealed value cannot be moved to another session or field.
 * Opening is not offered here: only `vault/open.ts` opens, for DOC-03 and the age band.
 */
export class IdentifierVault {
  constructor(readonly ring: KeyRing) {}

  async seal(
    sessionId: SessionId,
    field: RestrictedField,
    text: string,
  ): Promise<Result<SealedValue>> {
    try {
      const { keyId, key: pending } = this.ring.current();
      const key = await pending;
      const nonce = webcrypto.getRandomValues(new Uint8Array(NONCE_BYTES));
      const ciphertext = await webcrypto.subtle.encrypt(
        { name: "AES-GCM", iv: nonce, additionalData: associatedData(sessionId, field) },
        key,
        new TextEncoder().encode(text),
      );
      return ok({ keyId, nonce: toBase64url(nonce), ciphertext: toBase64url(ciphertext) });
    } catch {
      return fail("INTERNAL", "identifier could not be sealed");
    }
  }
}

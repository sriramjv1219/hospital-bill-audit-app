import "server-only";
import { webcrypto } from "node:crypto";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import type { RestrictedField, SealedValue } from "@/units/bill-analysis/model/reading";
import { associatedData } from "@/units/bill-analysis/vault/identifierVault";
import type { KeyRing } from "@/units/bill-analysis/vault/keyRing";

/**
 * Opens a sealed restricted value (security-design.md section 3; BR1.7, BR3.10). Only the DOC-03
 * comparison and the age-band derivation may import this module; an architecture test fails if
 * any other module does. The opened text lives only for the comparison and is never logged,
 * stored or returned to a caller outside those two. A value sealed for another session or field,
 * or with a key no longer held, does not open (`NOT_FOUND`, with no detail).
 */
export async function openSealed(
  ring: KeyRing,
  sessionId: SessionId,
  field: RestrictedField,
  sealed: SealedValue,
): Promise<Result<string>> {
  const pending = ring.find(sealed.keyId);
  if (!pending) return fail("NOT_FOUND", "sealed value cannot be opened");
  try {
    const key = await pending;
    const plain = await webcrypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: new Uint8Array(Buffer.from(sealed.nonce, "base64url")),
        additionalData: associatedData(sessionId, field),
      },
      key,
      new Uint8Array(Buffer.from(sealed.ciphertext, "base64url")),
    );
    return ok(new TextDecoder().decode(plain));
  } catch {
    return fail("NOT_FOUND", "sealed value cannot be opened");
  }
}

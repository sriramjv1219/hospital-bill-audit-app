import "server-only";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/**
 * Hashing and sealing for the staff cookies (NFR7.4, NFR7.14; security-design.md sections 1 and 2).
 * Random values come from the contracts unit's `newSecretToken` (CN-15); nothing here makes randomness.
 */

/** SHA-256 of `text` as 64 lower-case hex characters: what the store keeps of a token or a `state`. */
export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function mac(key: Buffer, purpose: string, payload: string): string {
  return createHmac("sha256", key).update(`${purpose}\n${payload}`, "utf8").digest("base64url");
}

/**
 * Seals `payload` with an HMAC-SHA-256 under `key`, bound to `purpose` so a value sealed for one cookie
 * is never accepted as another. The payload must not contain a dot.
 */
export function seal(key: Buffer, purpose: string, payload: string): string {
  return `${payload}.${mac(key, purpose, payload)}`;
}

/** The payload of a value sealed by {@link seal}, or `undefined` when the seal does not match. */
export function unseal(
  key: Buffer,
  purpose: string,
  sealed: string | undefined,
): string | undefined {
  if (typeof sealed !== "string" || sealed.length > 4096) return undefined;
  const dot = sealed.lastIndexOf(".");
  if (dot <= 0) return undefined;
  const payload = sealed.slice(0, dot);
  const given = Buffer.from(sealed.slice(dot + 1), "utf8");
  const expected = Buffer.from(mac(key, purpose, payload), "utf8");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return undefined;
  return payload;
}

/** The two sealed cookies' purposes. */
export const SESSION_PURPOSE = "hbc_staff";
/** The login cookie's purpose: sealed apart, so one never opens as the other (security-design.md 1). */
export const LOGIN_PURPOSE = "hbc_staff_login";

import "@/units/findings-report/boundary";
import type { FindingId, SessionId } from "@/contracts/types/ids";

/*
 * The FindingIdDeriver (BR2.5; entities.md; change note CN-19): `fnd_` plus the first 16 bytes of
 * HMAC-SHA-256 keyed by the session ID over the finding's group key, as 22 URL-safe base64
 * characters. The same finding in the same session gets the same ID after a re-run, so its mark
 * survives; another session gets another ID; the ID says nothing about the group key.
 */

const encoder = new TextEncoder();
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** URL-safe base64 without padding. */
export function base64Url(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const n = (a << 16) | (b << 8) | c;
    out += ALPHABET[(n >> 18) & 63] + ALPHABET[(n >> 12) & 63];
    if (i + 1 < bytes.length) out += ALPHABET[(n >> 6) & 63];
    if (i + 2 < bytes.length) out += ALPHABET[n & 63];
  }
  return out;
}

/** Derives a finding's ID from its session and group key (BR2.5). */
export async function deriveFindingId(sessionId: SessionId, groupKey: string): Promise<FindingId> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(sessionId),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(groupKey)));
  return `fnd_${base64Url(mac.slice(0, 16))}` as FindingId;
}

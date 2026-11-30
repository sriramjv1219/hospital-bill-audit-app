import "server-only";
import crypto from "node:crypto";
import type { Result } from "@/contracts/types/errors";
import type { Id, IdKind } from "@/contracts/types/ids";
import { fail, ok } from "@/contracts/server/errors/result";
import { ID_KINDS } from "@/contracts/server/ids/kinds";
import { ids } from "@/contracts/server/schemas/primitives";

/** Random bytes per ID: 128 bits (BR3.2, NFR7.3). */
const RANDOM_BYTES = 16;

/** 16 bytes from the platform's cryptographically secure source, as URL-safe base64 (TS-4). */
function secureRandomPart(): string {
  return crypto.randomBytes(RANDOM_BYTES).toString("base64url");
}

/**
 * A new random ID of `kind`: the kind's prefix plus 22 URL-safe base64 characters from
 * 16 secure random bytes. Never sequential, never derived from content or time (BR3.2).
 * Nothing else in the code base creates IDs.
 */
export function newId<K extends Exclude<IdKind, "CheckId">>(kind: K): Id<K> {
  return `${ID_KINDS[kind].prefix}${secureRandomPart()}` as Id<K>;
}

/**
 * Reads an ID of `kind` from text crossing a boundary; a wrong prefix, length or character
 * gives `VALIDATION_FAILED` (BR3.1).
 */
export function parseId<K extends IdKind>(kind: K, text: unknown): Result<Id<K>> {
  const parsed = ids[kind].safeParse(text);
  if (!parsed.success) return fail("VALIDATION_FAILED", "not an ID of the expected kind");
  return ok(parsed.data as Id<K>);
}

/**
 * A per-request correlation ID for log lines (`req_` + 22 characters). Random, never
 * derived from the session (security-design.md section 5).
 */
export function newCorrelationId(): string {
  return `req_${secureRandomPart()}`;
}

/** A random opaque name, for example a temporary folder name that must not be the session ID. */
export function newOpaqueName(): string {
  return secureRandomPart();
}

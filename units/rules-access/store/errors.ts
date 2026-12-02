import "server-only";
import type { Failure } from "@/contracts/types/errors";
import { fail } from "@/contracts/server/errors/result";

const NETWORK_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "ETIMEDOUT",
  "EPIPE",
  "EAI_AGAIN",
]);

/**
 * Turns anything a database driver throws into one typed failure (plan Step 5: no raw database
 * error leaves the unit). A lock that was not free in time is `LIBRARY_BUSY`; a connection, a
 * timeout or a server shutting down is `STORE_UNAVAILABLE`; anything else is an unexpected fault
 * (`INTERNAL`). The driver's message is never copied: it could name a value.
 */
export function mapStoreError(error: unknown): Failure {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code: unknown }).code)
      : "";
  if (code === "55P03") return fail("LIBRARY_BUSY", "the library lock was not free in time");
  const unavailable =
    NETWORK_CODES.has(code) ||
    code.startsWith("08") ||
    code.startsWith("53") ||
    code.startsWith("57") ||
    code === "40001" ||
    code === "40P01" ||
    code === "25P03" ||
    (error instanceof Error && /timeout|terminated|not queryable|ended/i.test(error.message));
  if (unavailable) return fail("STORE_UNAVAILABLE", "the store did not answer");
  return fail("INTERNAL", "the store refused the request");
}

import "server-only";
import { newOpaqueName } from "@/contracts/server/ids/newId";
import { RECORD_ID_PREFIXES } from "@/units/test-set-quality/model/entities";

/**
 * A new record ID for a test-set record with no contracts ID kind (a decision, a label, a
 * reconciliation, a deletion event): its fixed prefix plus 22 characters from 16 secure random bytes,
 * made by the contracts ID maker (ground rules: random IDs come only from contracts/server/ids).
 */
export function newRecordId(kind: keyof typeof RECORD_ID_PREFIXES): string {
  return `${RECORD_ID_PREFIXES[kind]}${newOpaqueName()}`;
}

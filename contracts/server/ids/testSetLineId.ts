import "server-only";
import { createHash } from "node:crypto";
import type { LineId, TestBillId } from "@/contracts/types/ids";

/**
 * The line ID of one line of a test bill (test-set-quality BR4.7; change note CN-47): `lin_` plus
 * the first 22 URL-safe base64 characters of SHA-256 over `testBillId|page|line`. The same line
 * gets the same ID in both labels and in the export, and labellers never type one.
 *
 * It has the `LineId` shape but is derived, not random: the one exception to "nothing else makes
 * IDs" (contracts BR3.2), as the FindingId precedent. It carries no session meaning: the LineId
 * kind's session-scoped flag governs product data only, and nothing here is deleted with a session.
 * `page` and `line` count from 1.
 */
export function testSetLineId(testBillId: TestBillId, page: number, line: number): LineId {
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(line) || line < 1) {
    throw new RangeError("page and line count from 1");
  }
  const digest = createHash("sha256").update(`${testBillId}|${page}|${line}`).digest("base64url");
  return `lin_${digest.slice(0, 22)}` as LineId;
}

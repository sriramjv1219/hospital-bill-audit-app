import "server-only";
import { z } from "zod";
import { ids, instant } from "@/contracts/server/schemas/primitives";
import { LabelDraft } from "@/contracts/server/schemas/operations";

/*
 * The stored label draft (internal-ui change note CN-IU3; security-design section 9; NFR8.3; BR4.2,
 * BR4.3). Kept apart from `entities.ts`, whose records hold no session ID: a draft keeps the staff
 * session ID (`sts_…`, an identifier, never the cookie's secret token) whose save last wrote the
 * access-log entry, so later saves in that session write none. It never holds a patient session ID.
 */

/** One labeller's draft of one bill: at most one per bill and labeller. */
export const LabelDraftRecord = z.strictObject({
  testBillId: ids.TestBillId,
  labeller: ids.StaffId,
  revision: z.int().min(1).max(1_000_000_000),
  draft: LabelDraft,
  loggedForSession: ids.StaffSessionId,
  savedAt: instant,
});
/** A label draft. */
export type LabelDraftRecord = z.output<typeof LabelDraftRecord>;

/** How long a draft is kept after its last save (BR4.3): 30 days. */
export const LABEL_DRAFT_KEEP_MS = 30 * 24 * 60 * 60 * 1000;

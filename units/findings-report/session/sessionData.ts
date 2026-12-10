import "@/units/findings-report/boundary";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { ConsentedFinding } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import { readCurrent, storeCall } from "@/units/findings-report/content/readCurrent";
import type { ReportStore } from "@/units/findings-report/store/reportStore";

/*
 * Session data (W8; BR14.1 to BR14.3). Deletion writes the closed marker first, so every later
 * write is refused, then deletes and confirms nothing remains; it is safe to repeat. The consented
 * extract holds IDs, categories, classes, confidence, amounts, routes, marks and line IDs only:
 * never wording or line text (BR14.2).
 */

/** The six session-keyed entities this unit owns (BR14.3; the registry's entries and children). */
export const SESSION_KEYED_ENTITIES: readonly string[] = [
  "Finding",
  "FindingMark",
  "ReportRevision",
  "ReportBillDetails",
  "WithheldFinding",
  "FirstLookSummary",
];

/** Deletes every document of the session (W8); refuses later writes. */
export async function deleteSessionData(
  store: ReportStore,
  sessionId: SessionId,
): Promise<Result<{ deleted: true }>> {
  const closed = await storeCall(() => store.closeSession(sessionId));
  if (!closed.ok) return closed;
  const deleted = await storeCall(() => store.deleteSession(sessionId));
  if (!deleted.ok) return deleted;
  const empty = await storeCall(() => store.confirmEmpty(sessionId));
  if (!empty.ok) return empty;
  if (!empty.value) return fail("STORE_UNAVAILABLE", "session data remains after deletion");
  return ok({ deleted: true as const });
}

/**
 * The consented extract of the served revision; empty only before any report (BR14.2). A read that
 * overlaps a publish gives STORE_UNAVAILABLE from `readCurrent`, never an empty list (review R-01).
 */
export async function consentedExtract(
  store: ReportStore,
  sessionId: SessionId,
): Promise<Result<{ findings: ConsentedFinding[] }>> {
  const current = await readCurrent(store, sessionId);
  if (!current.ok) return current.error.code === "NOT_FOUND" ? ok({ findings: [] }) : current;
  const { data, marks } = current.value;
  const linesOf = new Map<string, ConsentedFinding["lineIds"]>();
  for (const e of data.evidence)
    linesOf.set(e.findingId, [...(linesOf.get(e.findingId) ?? []), e.lineId]);
  return ok({
    findings: data.findings.map((f) => {
      const mark = marks[f.findingId]?.mark;
      return {
        findingId: f.findingId,
        checkIds: [...f.checkIds],
        category: f.category,
        findingClass: f.findingClass,
        confidence: f.confidence,
        affectedAmount: f.affectedAmount,
        route: f.route,
        ...(mark ? { mark } : {}),
        lineIds: linesOf.get(f.findingId) ?? [],
      };
    }),
  });
}

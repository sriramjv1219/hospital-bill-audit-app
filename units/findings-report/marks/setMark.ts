import "@/units/findings-report/boundary";
import type { Result } from "@/contracts/types/errors";
import type { FindingId, SessionId } from "@/contracts/types/ids";
import { fail } from "@/contracts/server/errors/result";
import { readCurrent, storeCall } from "@/units/findings-report/content/readCurrent";
import { STORED_SCHEMA_VERSION, type MarksDocument } from "@/units/findings-report/model/stored";
import type { ReportStore } from "@/units/findings-report/store/reportStore";

/*
 * Marking a finding (W5; BR2.5, BR11.1). Any finding of the served revision can be marked, of any
 * class. The marks document is replaced whole. A mark on a finding that later leaves the report is
 * kept, hidden, and shows again if the finding returns (S8); marks go with the session.
 */

/** What a mark is (C11 `setMark`). */
export interface MarkRequest {
  readonly sessionId: SessionId;
  readonly findingId: FindingId;
  readonly mark: "will-ask" | "not-pursuing";
}

/** Sets one mark; NOT_FOUND when the finding is not in the served revision. */
export async function setMark(
  store: ReportStore,
  input: MarkRequest,
  now: () => string = () => new Date().toISOString(),
): Promise<Result<void>> {
  const current = await readCurrent(store, input.sessionId);
  if (!current.ok) return current;
  if (!current.value.data.findings.some((f) => f.findingId === input.findingId)) {
    return fail("NOT_FOUND", "no such finding in the report");
  }
  const marks: MarksDocument = { schemaVersion: STORED_SCHEMA_VERSION, marks: {} };
  for (const [id, mark] of Object.entries(current.value.marks)) {
    if (mark) marks.marks[id as FindingId] = mark;
  }
  marks.marks[input.findingId] = { mark: input.mark, markedAt: now() };
  return storeCall(() => store.replaceMarks(input.sessionId, marks));
}

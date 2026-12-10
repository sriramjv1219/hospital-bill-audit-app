import "@/units/findings-report/boundary";
import type { Result } from "@/contracts/types/errors";
import type { ReportBillDetailsInput } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import type { BuiltFindings } from "@/units/findings-report/build/findingBuilder";
import { LineIndex } from "@/units/findings-report/build/lineIndex";
import type {
  ChunkPart,
  ReportBillHead,
  ReportHead,
  RevisionChunk,
  StoredEvidence,
  StoredFinding,
  WithheldFinding,
  WithheldShare,
} from "@/units/findings-report/model/stored";
import { CHUNK_PARTS } from "@/units/findings-report/model/stored";
import { chunkPart, itemsOf, type PlannedChunk } from "@/units/findings-report/store/chunking";

/*
 * A revision's stored parts (entities.md ReportRevision and its children; R-12): the findings,
 * evidence, withheld findings and their shares, the bill details copy split into its head, lines
 * and unread lines, and the report head. Each part is cut into chunks of at most 256 KB as stored.
 */

/** Everything one revision holds, as the read side and `buildReport` use it. */
export interface RevisionData {
  readonly findings: StoredFinding[];
  readonly evidence: StoredEvidence[];
  readonly withheld: WithheldFinding[];
  readonly withheldShares: WithheldShare[];
  readonly details: ReportBillDetailsInput;
  readonly head: ReportHead;
}

/** The bill details copy without its lines (entities.md ReportBillDetails). */
export function billHeadOf(details: ReportBillDetailsInput): ReportBillHead {
  const { lines: _lines, unreadLines: _unread, ...head } = details;
  void _lines;
  void _unread;
  return head;
}

/** Plans every chunk of a revision, in the part order of the header. */
export function planChunks(
  sessionId: string,
  revision: number,
  built: Pick<BuiltFindings, "findings" | "evidence" | "withheld" | "withheldShares">,
  details: ReportBillDetailsInput,
  head: ReportHead,
): Result<PlannedChunk[]> {
  const parts: Record<ChunkPart, readonly unknown[]> = {
    findings: built.findings,
    evidence: built.evidence,
    withheld: built.withheld,
    "withheld-shares": built.withheldShares,
    "bill-head": [billHeadOf(details)],
    "bill-lines": details.lines,
    "bill-unread": details.unreadLines,
    "report-head": [head],
  };
  const planned: PlannedChunk[] = [];
  for (const part of CHUNK_PARTS) {
    const chunks = chunkPart(sessionId, revision, part, parts[part]);
    if (!chunks.ok) return chunks;
    planned.push(...chunks.value);
  }
  return ok(planned);
}

/** Puts a revision back together from its chunks; INTERNAL when a part is missing. */
export function revisionFrom(chunks: readonly RevisionChunk[]): Result<RevisionData> {
  const billHead = itemsOf(chunks, "bill-head")[0];
  const head = itemsOf(chunks, "report-head")[0];
  if (!billHead || !head) return fail("INTERNAL", "a revision part is missing");
  return ok({
    findings: itemsOf(chunks, "findings"),
    evidence: itemsOf(chunks, "evidence"),
    withheld: itemsOf(chunks, "withheld"),
    withheldShares: itemsOf(chunks, "withheld-shares"),
    details: {
      ...billHead,
      lines: itemsOf(chunks, "bill-lines"),
      unreadLines: itemsOf(chunks, "bill-unread"),
    },
    head,
  });
}

/** The stored revision as the first-look builder takes it. */
export function builtOf(data: RevisionData): Pick<BuiltFindings, "findings" | "index"> {
  return { findings: data.findings, index: new LineIndex(data.details) };
}

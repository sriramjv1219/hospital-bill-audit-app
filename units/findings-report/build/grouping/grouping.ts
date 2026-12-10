import "@/units/findings-report/boundary";
import type { CheckId, FileId, LineId } from "@/contracts/types/ids";
import type { CheckResult } from "@/contracts/types/shapes";
import type { LineIndex } from "@/units/findings-report/build/lineIndex";
import { sharesOf } from "@/units/findings-report/build/money/money";
import { mergedClass } from "@/units/findings-report/build/classing/classing";
import type { Candidate, GroupedFinding } from "@/units/findings-report/build/types";

/*
 * Candidates and grouping (BR2.1 to BR2.3). One candidate per check result; candidates of the same
 * check about the same item in the same bill merge. The group key is built only from keys that
 * survive a rebuild (the bill's key and the item's key), never from class or confidence, so a
 * finding keeps its ID, and its mark, when its confidence changes (BR2.5, S16).
 */

/** An item key from a description: lower case, with spaces and punctuation removed (BR2.2). */
export function descriptionKey(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

/** The group key of a result (BR2.2), or its result key when it may not merge. */
export function groupKeyOf(checkId: CheckId, result: CheckResult, index: LineIndex): string {
  const first = index.ordered(result.lineRefs.map((r) => r.lineId))[0];
  const line = first ? index.line(first) : undefined;
  if (!line) return `${checkId}|result|${result.resultKey}`;
  const bill = index.doc(line.billDocumentId)?.billKey;
  const item =
    result.reference?.itemKey ??
    line.catalogueEntryKey ??
    (descriptionKey(line.descriptionAsRead) || undefined);
  if (!bill || !item) return `${checkId}|result|${result.resultKey}`;
  return `${checkId}|${bill}|${item}`.slice(0, 400);
}

/** One candidate per result (BR2.1), with its shares placed on its lines (BR3.1). */
export function candidateOf(checkId: CheckId, result: CheckResult, index: LineIndex): Candidate {
  const lineIds = index.ordered(result.lineRefs.map((r) => r.lineId));
  const { shares, unallocated } = sharesOf(result, lineIds, index);
  const guidance = result.kind === "guidance";
  return {
    checkId,
    resultKey: result.resultKey,
    groupKey: groupKeyOf(checkId, result, index),
    kind: result.kind,
    findingClass: guidance ? "explained" : result.suggestedClass,
    confidence: result.confidence,
    whoToAsk: guidance ? "explained" : result.whoToAsk,
    lineIds,
    shares,
    unallocated,
    hasLineShares: result.lineShares !== undefined,
    documentRefs: [...result.documentRefs],
    ...(result.reference ? { reference: result.reference } : {}),
    facts: result.facts,
    ...(result.settlingDocument ? { settlingDocument: result.settlingDocument } : {}),
    ...(result.billed !== undefined ? { billed: result.billed } : {}),
    ...(result.expected !== undefined ? { expected: result.expected } : {}),
    ...(result.difference !== undefined ? { difference: result.difference } : {}),
  };
}

/**
 * Merges candidates that share a group key (BR2.3): every line once with its largest share, the
 * unallocated differences added, the strongest class and the lowest confidence of that class, and
 * the unions of documents. The first candidate of the strongest class gives the route, facts and
 * reference used for wording. Groups come out in the order of their first candidate.
 */
export function group(candidates: readonly Candidate[], index: LineIndex): GroupedFinding[] {
  const groups = new Map<string, Candidate[]>();
  for (const c of candidates) {
    const list = groups.get(c.groupKey) ?? [];
    list.push(c);
    groups.set(c.groupKey, list);
  }
  const out: GroupedFinding[] = [];
  for (const members of groups.values()) {
    const { findingClass, confidence } = mergedClass(members);
    const lead = members.find((m) => m.findingClass === findingClass) ?? members[0];
    const shares = new Map<LineId, number>();
    for (const m of members) {
      for (const [id, share] of m.shares) shares.set(id, Math.max(shares.get(id) ?? 0, share));
    }
    const lineIds = index.ordered(members.flatMap((m) => m.lineIds));
    const unallocated = members.reduce((s, m) => s + m.unallocated, 0);
    const shared = [...shares.values()].reduce((s, v) => s + v, 0);
    const documentRefs = [...new Set<FileId>(members.flatMap((m) => m.documentRefs))];
    out.push({
      ...lead,
      findingClass,
      confidence,
      lineIds,
      shares,
      unallocated,
      hasLineShares: members.every((m) => m.hasLineShares),
      documentRefs,
      resultKeys: members.map((m) => m.resultKey),
      references: referencesOf(members),
      affectedAmount: shared + unallocated,
    });
  }
  return out;
}

type Reference = NonNullable<CheckResult["reference"]>;

/** The references of a merged finding: the union of its members' (BR2.3). */
export function referencesOf(members: readonly Candidate[]): Reference[] {
  const seen = new Set<string>();
  const out: Reference[] = [];
  for (const m of members) {
    if (!m.reference) continue;
    const key = JSON.stringify(m.reference);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(m.reference);
    }
  }
  return out;
}

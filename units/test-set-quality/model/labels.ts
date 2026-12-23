import "server-only";
import type { z } from "zod";
import type { Failure, Result } from "@/contracts/types/errors";
import type { LineId, TestBillId } from "@/contracts/types/ids";
import type { LabelDifference, LabelledBillValidator } from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import { testSetLineId } from "@/contracts/server/ids/testSetLineId";
import { LinePosition, type LabelEnvelope } from "@/contracts/server/schemas/operations";
import type { StoredIssueLabel, StoredPageLines } from "@/units/test-set-quality/model/entities";

/*
 * The labelling model (BR4.6, BR4.7, BR5.1, BR5.2; FD review-02 R-12; code-generation Step 5). Pure
 * functions: line IDs from positions, the differences between two labels in a fixed order, and the
 * reconciled label as the first label with every settlement applied.
 */

/** A label once its line IDs are set: what the store keeps. */
export interface FilledLabel {
  readonly labelledBill: Record<string, unknown>;
  readonly pageLines: readonly StoredPageLines[];
  readonly issueLabels: readonly StoredIssueLabel[];
}

/** A refusal that also lists its failing items, which the internal boundary answers as `problems`. */
export type ProblemFailure = Failure & {
  readonly problems: readonly { position: number; key: string; field: string; reason: string }[];
};

const key = (page: number, line: number) => `${page}:${line}`;

function refuse(path: string): Failure {
  return fail("VALIDATION_FAILED", `label refused at ${path}`);
}

/** The parts of a label envelope `fillLineIds` reads. */
export type LabelEnvelopeValue = z.output<typeof LabelEnvelope>;

/**
 * Sets every line ID of a submitted label from its position (BR4.7; R-12), then runs the strict
 * LabelledBill check through the injected validator (Q7). Refused with `VALIDATION_FAILED` naming
 * the path when: the page lines do not cover exactly the bill's pages, or list a page twice; a bill
 * line carries its own `lineId`, has no position, names a position not in the page lines, or shares
 * a position with another line; an issue label repeats a check, names an undeclared check or a
 * position not in the page lines; the labelled bill names another test bill. A validator refusal is
 * passed on as it is (`SCHEMA_VERSION_UNKNOWN` or `VALIDATION_FAILED`).
 */
export function fillLineIds(input: {
  readonly testBillId: TestBillId;
  readonly envelope: LabelEnvelopeValue;
  /** The bill's redacted page numbers; the page lines must list exactly these. */
  readonly pages: readonly number[];
  readonly declaredChecks: ReadonlySet<string>;
  readonly validate: LabelledBillValidator;
}): Result<FilledLabel> {
  const { testBillId, envelope } = input;
  const seenPages = new Set<number>();
  for (const [p, page] of envelope.pageLines.entries()) {
    if (seenPages.has(page.pageNumber)) return refuse(`pageLines[${p}].pageNumber`);
    seenPages.add(page.pageNumber);
  }
  const wanted = [...input.pages].sort((a, b) => a - b);
  const given = [...seenPages].sort((a, b) => a - b);
  if (wanted.length !== given.length || wanted.some((n, i) => n !== given[i])) {
    return refuse("pageLines");
  }
  const positions = new Set<string>();
  const pageLines: StoredPageLines[] = [...envelope.pageLines]
    .sort((a, b) => a.pageNumber - b.pageNumber)
    .map((page) => ({
      pageNumber: page.pageNumber,
      lines: page.lines.map((line, i) => {
        positions.add(key(page.pageNumber, i + 1));
        return {
          lineId: testSetLineId(testBillId, page.pageNumber, i + 1),
          cells: line.cells.map((c) => ({ field: c.field, text: c.text })),
          features: [...line.features],
        };
      }),
    }));
  const bill = structuredClone(envelope.labelledBill) as Record<string, unknown>;
  if (bill.testBillId !== testBillId) return refuse("labelledBill.testBillId");
  const documents = bill.billDocuments;
  if (!Array.isArray(documents)) return refuse("labelledBill.billDocuments");
  const used = new Set<string>();
  for (const [d, doc] of documents.entries()) {
    const lines = (doc as { lines?: unknown } | null)?.lines;
    if (!Array.isArray(lines)) return refuse(`labelledBill.billDocuments[${d}].lines`);
    for (const [l, raw] of lines.entries()) {
      const path = `labelledBill.billDocuments[${d}].lines[${l}]`;
      if (typeof raw !== "object" || raw === null) return refuse(path);
      const line = raw as Record<string, unknown>;
      if ("lineId" in line) return refuse(`${path}.lineId`);
      const at = LinePosition.safeParse(line.at);
      if (!at.success) return refuse(`${path}.at`);
      const k = key(at.data.page, at.data.line);
      if (!positions.has(k) || used.has(k)) return refuse(`${path}.at`);
      used.add(k);
      delete line.at;
      line.lineId = testSetLineId(testBillId, at.data.page, at.data.line);
    }
  }
  const issueLabels: StoredIssueLabel[] = [];
  const seenChecks = new Set<string>();
  for (const [i, issue] of envelope.issueLabels.entries()) {
    if (seenChecks.has(issue.checkId) || !input.declaredChecks.has(issue.checkId)) {
      return refuse(`issueLabels[${i}].checkId`);
    }
    seenChecks.add(issue.checkId);
    const lineIds = new Set<LineId>();
    for (const [j, at] of issue.lines.entries()) {
      if (!positions.has(key(at.page, at.line))) return refuse(`issueLabels[${i}].lines[${j}]`);
      lineIds.add(testSetLineId(testBillId, at.page, at.line));
    }
    issueLabels.push({ checkId: issue.checkId, lineIds: [...lineIds].sort() });
  }
  issueLabels.sort((a, b) => (a.checkId < b.checkId ? -1 : 1));
  const checked = input.validate(bill);
  if (!checked.ok) return checked;
  return ok({ labelledBill: checked.value as Record<string, unknown>, pageLines, issueLabels });
}

/**
 * The stored label in the label envelope's shape (internal-ui CN-IU2, NFR8.3 (3)): the reverse of
 * {@link fillLineIds}. Each page line drops its `lineId`; each bill line's `lineId` becomes its
 * `at: { page, line }`; each issue label names its lines by position. So the labelling and labels
 * reads never hand a `lineId` to the browser. A line ID that is not one of the page lines (a stored
 * label cannot have one) is a fault, never passed on.
 */
export function toLabelEnvelope(label: FilledLabel): LabelEnvelopeValue {
  const positions = new Map<string, { page: number; line: number }>();
  const pageLines = label.pageLines.map((page) => ({
    pageNumber: page.pageNumber,
    lines: page.lines.map((line, i) => {
      positions.set(line.lineId, { page: page.pageNumber, line: i + 1 });
      return { cells: line.cells.map((c) => ({ ...c })), features: [...line.features] };
    }),
  }));
  const at = (lineId: unknown) => {
    const found = typeof lineId === "string" ? positions.get(lineId) : undefined;
    if (!found) throw new Error("stored label names a line that is not in its page lines");
    return { ...found };
  };
  const labelledBill = structuredClone(label.labelledBill);
  const documents = labelledBill.billDocuments;
  if (Array.isArray(documents)) {
    for (const doc of documents) {
      const lines = (doc as { lines?: unknown } | null)?.lines;
      if (!Array.isArray(lines)) continue;
      for (const line of lines as Record<string, unknown>[]) {
        const position = at(line.lineId);
        delete line.lineId;
        line.at = position;
      }
    }
  }
  return {
    schemaVersion: 1,
    labelledBill,
    pageLines,
    issueLabels: label.issueLabels.map((issue) => ({
      checkId: issue.checkId,
      lines: issue.lineIds.map(at),
    })),
  };
}

// ---------- Differences (BR5.1) ----------

/**
 * Text as the comparison sees it (BR5.1): case folded, punctuation dropped and spacing collapsed, so
 * "Rs. 1,200" and "rs 1200" agree. An empty cell counts as absent, as in the runner's line key.
 */
export function normaliseText(text: string): string {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

function cellMap(cells: readonly { field: string; text: string }[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const cell of cells) if (cell.text !== "") out.set(cell.field, cell.text);
  return out;
}

const json = (value: unknown) => (value === undefined ? undefined : JSON.stringify(value));

function sortedKeys(...objects: Record<string, unknown>[]): string[] {
  return [...new Set(objects.flatMap((o) => Object.keys(o)))].sort();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sameLeaf(a: unknown, b: unknown): boolean {
  if (typeof a === "string" && typeof b === "string") return normaliseText(a) === normaliseText(b);
  return a === b;
}

/** Field paths of the labelled bill where the two labels differ, in traversal order. */
function billPaths(a: unknown, b: unknown, path: string, out: LabelDifference[]): void {
  if (Array.isArray(a) && Array.isArray(b)) {
    const n = Math.max(a.length, b.length);
    for (let i = 0; i < n; i += 1) billPaths(a[i], b[i], `${path}[${i}]`, out);
    return;
  }
  if (isRecord(a) && isRecord(b)) {
    for (const k of sortedKeys(a, b)) billPaths(a[k], b[k], path ? `${path}.${k}` : k, out);
    return;
  }
  if (a === undefined && b === undefined) return;
  if (!isRecord(a) && !isRecord(b) && !Array.isArray(a) && !Array.isArray(b) && sameLeaf(a, b)) {
    return;
  }
  out.push({
    differenceKey: `bill:${path}`,
    kind: "labelled-bill",
    first: json(a),
    second: json(b),
  });
}

/**
 * The differences between two complete labels (BR5.1), in a fixed order so the same pair always
 * gives the same list (NFR6.1): page lines by page then line (a line in one label only, then its
 * differing cells by field name, then its feature tags), then the labelled bill's fields by path,
 * then the issue labels by check ID.
 */
export function differences(first: FilledLabel, second: FilledLabel): LabelDifference[] {
  const out: LabelDifference[] = [];
  const pagesA = new Map(first.pageLines.map((p) => [p.pageNumber, p.lines]));
  const pagesB = new Map(second.pageLines.map((p) => [p.pageNumber, p.lines]));
  const pages = [...new Set([...pagesA.keys(), ...pagesB.keys()])].sort((a, b) => a - b);
  for (const page of pages) {
    const linesA = pagesA.get(page) ?? [];
    const linesB = pagesB.get(page) ?? [];
    for (let i = 0; i < Math.max(linesA.length, linesB.length); i += 1) {
      const la = linesA[i];
      const lb = linesB[i];
      const at = `${page}:${i + 1}`;
      if (!la || !lb) {
        const strip = (l: typeof la) => l && { cells: l.cells, features: l.features };
        out.push({
          differenceKey: `line:${at}`,
          kind: "page-line",
          first: json(strip(la)),
          second: json(strip(lb)),
        });
        continue;
      }
      const ca = cellMap(la.cells);
      const cb = cellMap(lb.cells);
      for (const field of [...new Set([...ca.keys(), ...cb.keys()])].sort()) {
        const ta = ca.get(field);
        const tb = cb.get(field);
        if (ta !== undefined && tb !== undefined && normaliseText(ta) === normaliseText(tb))
          continue;
        out.push({ differenceKey: `cell:${at}:${field}`, kind: "cell", first: ta, second: tb });
      }
      const fa = [...la.features].sort();
      const fb = [...lb.features].sort();
      if (json(fa) !== json(fb)) {
        out.push({
          differenceKey: `cell:${at}:#features`,
          kind: "cell",
          first: json(fa),
          second: json(fb),
        });
      }
    }
  }
  billPaths(first.labelledBill, second.labelledBill, "", out);
  const issuesA = new Map(first.issueLabels.map((i) => [i.checkId as string, i.lineIds]));
  const issuesB = new Map(second.issueLabels.map((i) => [i.checkId as string, i.lineIds]));
  for (const checkId of [...new Set([...issuesA.keys(), ...issuesB.keys()])].sort()) {
    const a = issuesA.get(checkId);
    const b = issuesB.get(checkId);
    const sa = a && [...a].sort();
    const sb = b && [...b].sort();
    if (json(sa) === json(sb)) continue;
    out.push({
      differenceKey: `issue:${checkId}`,
      kind: "issue",
      first: json(sa),
      second: json(sb),
    });
  }
  return out;
}

// ---------- Reconciliation (BR5.2, BR11.3) ----------

/** One settlement as `applySettlements` reads it. */
export interface Settlement {
  readonly differenceKey: string;
  readonly resolution: "first-label" | "second-label" | "new-value";
  readonly value?: string;
  readonly reason: string;
}

function problemFailure(keys: readonly string[], reason: string): ProblemFailure {
  const base = fail("VALIDATION_FAILED", `${keys.length} difference(s) ${reason}`);
  return {
    ...base,
    problems: keys.slice(0, 100).map((k, position) => ({ position, key: k, field: "", reason })),
  };
}

function parseJson(text: string | undefined): { ok: true; value: unknown } | { ok: false } {
  if (text === undefined) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

/** Sets or deletes the value at a labelled-bill path such as `billDocuments[0].lines[3].netAmount`. */
function setAtPath(root: Record<string, unknown>, path: string, value: unknown): boolean {
  const parts = [...path.matchAll(/([^.[\]]+)|\[(\d+)\]/g)].map((m) =>
    m[2] !== undefined ? Number(m[2]) : m[1],
  );
  let node: unknown = root;
  for (let i = 0; i < parts.length - 1; i += 1) {
    const part = parts[i] as string;
    if (node === null || typeof node !== "object") return false;
    const holder = node as Record<string | number, unknown>;
    if (holder[part] === undefined) holder[part] = typeof parts[i + 1] === "number" ? [] : {};
    node = holder[part];
  }
  const last = parts[parts.length - 1];
  if (node === null || typeof node !== "object" || last === undefined) return false;
  if (value === undefined) {
    if (Array.isArray(node) && typeof last === "number") node.splice(last, 1);
    else delete (node as Record<string | number, unknown>)[last as string];
  } else {
    (node as Record<string | number, unknown>)[last as string] = value;
  }
  return true;
}

function getAtPath(root: unknown, path: string): unknown {
  const parts = [...path.matchAll(/([^.[\]]+)|\[(\d+)\]/g)].map((m) =>
    m[2] !== undefined ? Number(m[2]) : m[1],
  );
  let node: unknown = root;
  for (const part of parts) {
    if (node === null || typeof node !== "object") return undefined;
    node = (node as Record<string | number, unknown>)[part as string];
  }
  return node;
}

/**
 * The reconciled label (BR5.2, BR11.3): the first label with every settlement applied. Refused with
 * `VALIDATION_FAILED`, listing the differences as `problems`, when a difference has no settlement,
 * a settlement names no difference or repeats one, or a new value is missing or unreadable. The
 * result is checked strictly again: page lines must stay contiguous, every bill line and issue line
 * must name an existing page line, and the labelled bill must pass the validator.
 */
export function applySettlements(input: {
  readonly testBillId: TestBillId;
  readonly first: FilledLabel;
  readonly second: FilledLabel;
  readonly settlements: readonly Settlement[];
  readonly validate: LabelledBillValidator;
}): Result<FilledLabel> | ProblemFailure {
  const diffs = differences(input.first, input.second);
  const wanted = new Set(diffs.map((d) => d.differenceKey));
  const given = new Map<string, Settlement>();
  const unknown: string[] = [];
  for (const s of input.settlements) {
    if (!wanted.has(s.differenceKey) || given.has(s.differenceKey)) unknown.push(s.differenceKey);
    else given.set(s.differenceKey, s);
  }
  if (unknown.length > 0) return problemFailure(unknown, "named by a settlement do not exist");
  const unsettled = diffs.map((d) => d.differenceKey).filter((k) => !given.has(k));
  if (unsettled.length > 0) return problemFailure(unsettled, "are not settled");
  const noValue = [...given.values()]
    .filter((s) => s.resolution === "new-value" && s.value === undefined)
    .map((s) => s.differenceKey);
  if (noValue.length > 0) return problemFailure(noValue, "need a new value");

  const bill = structuredClone(input.first.labelledBill);
  const pages = new Map<number, Map<number, StoredPageLines["lines"][number] | undefined>>();
  for (const page of input.first.pageLines) {
    pages.set(page.pageNumber, new Map(page.lines.map((l, i) => [i + 1, structuredClone(l)])));
  }
  const issues = new Map<string, LineId[] | undefined>(
    input.first.issueLabels.map((i) => [i.checkId as string, [...i.lineIds]]),
  );
  const secondLines = new Map(input.second.pageLines.map((p) => [p.pageNumber, p.lines]));
  const secondIssues = new Map(
    input.second.issueLabels.map((i) => [i.checkId as string, i.lineIds]),
  );
  const bad: string[] = [];
  for (const s of given.values()) {
    if (s.resolution === "first-label") continue;
    const k = s.differenceKey;
    const fromSecond = s.resolution === "second-label";
    const parsed = fromSecond ? { ok: true as const, value: undefined } : parseJson(s.value);
    if (k.startsWith("cell:")) {
      const [, p, l, field] = k.split(":");
      const page = pages.get(Number(p));
      const line = page?.get(Number(l));
      if (!line || field === undefined) {
        bad.push(k);
        continue;
      }
      if (field === "#features") {
        const value = fromSecond
          ? secondLines.get(Number(p))?.[Number(l) - 1]?.features
          : parsed.ok && Array.isArray(parsed.value)
            ? (parsed.value as string[])
            : undefined;
        if (!value) bad.push(k);
        else (line as { features: string[] }).features = [...value];
        continue;
      }
      const text = fromSecond
        ? secondLines.get(Number(p))?.[Number(l) - 1]?.cells.find((c) => c.field === field)?.text
        : s.value;
      const cells = line.cells.filter((c) => c.field !== field);
      if (text !== undefined && text !== "") cells.push({ field, text });
      (line as { cells: typeof cells }).cells = cells.sort((a, b) => (a.field < b.field ? -1 : 1));
    } else if (k.startsWith("line:")) {
      const [, p, l] = k.split(":");
      const page = pages.get(Number(p)) ?? new Map();
      pages.set(Number(p), page);
      let value: unknown = fromSecond ? secondLines.get(Number(p))?.[Number(l) - 1] : undefined;
      if (!fromSecond) {
        if (!parsed.ok) {
          bad.push(k);
          continue;
        }
        value = parsed.value === null ? undefined : parsed.value;
      }
      if (value === undefined) page.set(Number(l), undefined);
      else {
        const v = value as { cells?: unknown; features?: unknown };
        if (!Array.isArray(v.cells) || !Array.isArray(v.features)) {
          bad.push(k);
          continue;
        }
        page.set(Number(l), {
          lineId: testSetLineId(input.testBillId, Number(p), Number(l)),
          cells: v.cells as { field: string; text: string }[],
          features: v.features as StoredPageLines["lines"][number]["features"],
        });
      }
    } else if (k.startsWith("bill:")) {
      const path = k.slice("bill:".length);
      const value = fromSecond
        ? structuredClone(getAtPath(input.second.labelledBill, path))
        : undefined;
      if (!fromSecond && !parsed.ok) {
        bad.push(k);
        continue;
      }
      if (!setAtPath(bill, path, fromSecond ? value : parsed.ok ? parsed.value : undefined))
        bad.push(k);
    } else if (k.startsWith("issue:")) {
      const checkId = k.slice("issue:".length);
      if (fromSecond) {
        const lines = secondIssues.get(checkId);
        issues.set(checkId, lines ? [...lines] : undefined);
        continue;
      }
      if (!parsed.ok || (parsed.value !== null && !Array.isArray(parsed.value))) {
        bad.push(k);
        continue;
      }
      if (parsed.value === null) {
        issues.set(checkId, undefined);
        continue;
      }
      const ids: LineId[] = [];
      for (const raw of parsed.value as unknown[]) {
        const at = LinePosition.safeParse(raw);
        if (!at.success) {
          bad.push(k);
          break;
        }
        ids.push(testSetLineId(input.testBillId, at.data.page, at.data.line));
      }
      issues.set(checkId, [...new Set(ids)].sort());
    }
  }
  if (bad.length > 0) return problemFailure(bad, "have a value that cannot be applied");

  const pageLines: StoredPageLines[] = [];
  const lineIds = new Set<string>();
  for (const [pageNumber, lines] of [...pages.entries()].sort(([a], [b]) => a - b)) {
    const kept = [...lines.entries()].filter(([, l]) => l !== undefined).sort(([a], [b]) => a - b);
    if (kept.some(([n], i) => n !== i + 1)) return refuse(`pageLines[${pageNumber}]`);
    const out = kept.map(([, l]) => l!);
    out.forEach((l) => lineIds.add(l.lineId));
    pageLines.push({ pageNumber, lines: out });
  }
  const issueLabels: StoredIssueLabel[] = [];
  for (const [checkId, ids] of [...issues.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (ids === undefined) continue;
    if (ids.some((id) => !lineIds.has(id))) return refuse(`issueLabels.${checkId}`);
    issueLabels.push({ checkId: checkId as StoredIssueLabel["checkId"], lineIds: ids });
  }
  for (const doc of (bill.billDocuments as { lines?: { lineId?: string }[] }[] | undefined) ?? []) {
    for (const line of doc.lines ?? []) {
      if (!line.lineId || !lineIds.has(line.lineId)) return refuse("labelledBill.billDocuments");
    }
  }
  const checked = input.validate(bill);
  if (!checked.ok) return checked;
  return ok({ labelledBill: checked.value as Record<string, unknown>, pageLines, issueLabels });
}

/** Two labels in submission order: the first submitted is "first-label" (BR5.2; the export, BR11.3). */
export function inSubmissionOrder<L extends { submittedAt: string; labelId: string }>(
  labels: readonly L[],
): L[] {
  return [...labels].sort(
    (a, b) => a.submittedAt.localeCompare(b.submittedAt) || a.labelId.localeCompare(b.labelId),
  );
}

import {
  BILL_FEATURES,
  CELL_FIELD_PATTERN,
  CELL_TEXT_MAX,
  CHECK_ID_PATTERN,
  LABEL_ENVELOPE_VERSION,
  MAX_ISSUE_LABELS,
  MAX_LINE_CELLS,
  MAX_PAGE_LINES,
  type BillFeature,
} from "@/contracts/shared/testSet/testSet";
import type { TextKey } from "@/text/catalogue";

/*
 * The label form's state (internal-ui W9 step 4; frontend-components LabelForm; NFR1.4;
 * performance-design section 3; code-generation Step 35 and Q4). It follows the contracts
 * `LabelEnvelope` field lists (`contracts/shared/testSet`, kept equal to the schema by a test):
 * - the labelled bill, which the envelope types as an open record (bill-analysis's strict
 *   LabelledBill check runs on the server), typed as JSON;
 * - the page lines, per page, each with its cells (field and text) and feature tags;
 * - the issue labels: a check and the lines it names, by page and line position.
 * Nothing is filled from any machine reading (FR16.7). A keystroke replaces one line's object only,
 * so a memoised row redraws alone. Drafts are built from this state off the keystroke path.
 */

/** One cell as typed. */
export interface CellState {
  readonly field: string;
  readonly text: string;
}

/** One page line as typed; `key` is local, never sent. */
export interface LineState {
  readonly key: string;
  readonly cells: readonly CellState[];
  readonly features: readonly BillFeature[];
}

/** One issue label as typed: the lines as "page:line" pairs, comma separated. */
export interface IssueState {
  readonly key: string;
  readonly checkId: string;
  readonly lines: string;
}

/** The whole form. */
export interface LabelFormState {
  readonly labelledBill: string;
  readonly pages: Readonly<Record<number, readonly LineState[]>>;
  readonly issues: readonly IssueState[];
}

let counter = 0;
/** A local key for a new row (never sent). */
export function newKey(): string {
  counter += 1;
  return `r${counter}`;
}

/** An empty line, with one empty cell. */
export function emptyLine(): LineState {
  return { key: newKey(), cells: [{ field: "", text: "" }], features: [] };
}

/** The empty form of a bill with these pages. */
export function emptyForm(pages: readonly number[]): LabelFormState {
  return {
    labelledBill: "",
    pages: Object.fromEntries(pages.map((p) => [p, [] as LineState[]])),
    issues: [],
  };
}

/** A starting labelled bill: the required parts, empty, for this bill. */
export function labelledBillTemplate(testBillId: string): string {
  return JSON.stringify(
    {
      schemaVersion: 1,
      testBillId,
      case: { detailsConfirmed: true, billStageMismatch: false, unassessedAmount: 0 },
      billDocuments: [],
      paymentReceipts: [],
      implantEvidence: [],
    },
    null,
    2,
  );
}

/** The draft key that keeps a labelled bill whose JSON does not parse yet. */
export const UNPARSED_KEY = "unparsedText";

const record = (v: unknown): Record<string, unknown> | undefined =>
  typeof v === "object" && v !== null && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;

/** The labelled bill as the form shows it, from a draft or a submitted label. */
export function billText(value: unknown): string {
  const bill = record(value);
  if (!bill || Object.keys(bill).length === 0) return "";
  const keys = Object.keys(bill);
  if (keys.length === 1 && keys[0] === UNPARSED_KEY && typeof bill[UNPARSED_KEY] === "string") {
    return bill[UNPARSED_KEY] as string;
  }
  return JSON.stringify(bill, null, 2);
}

/**
 * The form of a draft or a submitted envelope, for a bill with these pages. Anything malformed is
 * left out rather than guessed; pages the bill does not have are dropped.
 */
export function formOf(value: unknown, pages: readonly number[]): LabelFormState {
  const v = record(value) ?? {};
  const form: Record<number, LineState[]> = Object.fromEntries(pages.map((p) => [p, []]));
  for (const raw of Array.isArray(v.pageLines) ? v.pageLines : []) {
    const page = record(raw);
    const n = page?.pageNumber;
    if (typeof n !== "number" || !(n in form) || !Array.isArray(page?.lines)) continue;
    form[n] = (page.lines as unknown[]).slice(0, MAX_PAGE_LINES).map((rawLine) => {
      const line = record(rawLine) ?? {};
      const cells = (Array.isArray(line.cells) ? line.cells : [])
        .map((c) => record(c))
        .filter((c): c is Record<string, unknown> => c !== undefined)
        .slice(0, MAX_LINE_CELLS)
        .map((c) => ({
          field: typeof c.field === "string" ? c.field : "",
          text: typeof c.text === "string" ? c.text : "",
        }));
      const features = (Array.isArray(line.features) ? line.features : []).filter(
        (f): f is BillFeature => (BILL_FEATURES as readonly unknown[]).includes(f),
      );
      return { key: newKey(), cells, features };
    });
  }
  const issues = (Array.isArray(v.issueLabels) ? v.issueLabels : [])
    .map((raw) => record(raw))
    .filter((i): i is Record<string, unknown> => i !== undefined)
    .slice(0, MAX_ISSUE_LABELS)
    .map((i) => ({
      key: newKey(),
      checkId: typeof i.checkId === "string" ? i.checkId : "",
      // A draft keeps the lines as typed; a submitted label names them by position.
      lines:
        typeof i.lines === "string"
          ? i.lines
          : (Array.isArray(i.lines) ? i.lines : [])
              .map((at) => record(at))
              .filter((at): at is Record<string, unknown> => at !== undefined)
              .map((at) => `${String(at.page)}:${String(at.line)}`)
              .join(", "),
    }));
  return { labelledBill: billText(v.labelledBill), pages: form, issues };
}

/** A change to the form. */
export type LabelAction =
  | { readonly type: "bill"; readonly text: string }
  | { readonly type: "add-line"; readonly page: number }
  | { readonly type: "remove-line"; readonly page: number; readonly line: number }
  | {
      readonly type: "cell";
      readonly page: number;
      readonly line: number;
      readonly cell: number;
      readonly patch: Partial<CellState>;
    }
  | { readonly type: "add-cell"; readonly page: number; readonly line: number }
  | {
      readonly type: "remove-cell";
      readonly page: number;
      readonly line: number;
      readonly cell: number;
    }
  | {
      readonly type: "feature";
      readonly page: number;
      readonly line: number;
      readonly feature: BillFeature;
    }
  | { readonly type: "add-issue" }
  | {
      readonly type: "issue";
      readonly index: number;
      readonly patch: Partial<Omit<IssueState, "key">>;
    }
  | { readonly type: "remove-issue"; readonly index: number }
  | { readonly type: "replace"; readonly form: LabelFormState };

function withLine(
  state: LabelFormState,
  page: number,
  line: number,
  change: (l: LineState) => LineState,
): LabelFormState {
  const lines = state.pages[page];
  if (!lines || !lines[line]) return state;
  const next = [...lines];
  next[line] = change(lines[line]!);
  return { ...state, pages: { ...state.pages, [page]: next } };
}

/** The form after one change; only the changed line, page list and form objects are new. */
export function labelReducer(state: LabelFormState, action: LabelAction): LabelFormState {
  switch (action.type) {
    case "bill":
      return { ...state, labelledBill: action.text };
    case "add-line": {
      const lines = state.pages[action.page];
      if (!lines || lines.length >= MAX_PAGE_LINES) return state;
      return { ...state, pages: { ...state.pages, [action.page]: [...lines, emptyLine()] } };
    }
    case "remove-line": {
      const lines = state.pages[action.page];
      if (!lines) return state;
      return {
        ...state,
        pages: { ...state.pages, [action.page]: lines.filter((_, i) => i !== action.line) },
      };
    }
    case "cell":
      return withLine(state, action.page, action.line, (l) => ({
        ...l,
        cells: l.cells.map((c, i) => (i === action.cell ? { ...c, ...action.patch } : c)),
      }));
    case "add-cell":
      return withLine(state, action.page, action.line, (l) =>
        l.cells.length >= MAX_LINE_CELLS
          ? l
          : { ...l, cells: [...l.cells, { field: "", text: "" }] },
      );
    case "remove-cell":
      return withLine(state, action.page, action.line, (l) => ({
        ...l,
        cells: l.cells.filter((_, i) => i !== action.cell),
      }));
    case "feature":
      return withLine(state, action.page, action.line, (l) => ({
        ...l,
        features: l.features.includes(action.feature)
          ? l.features.filter((f) => f !== action.feature)
          : BILL_FEATURES.filter((f) => f === action.feature || l.features.includes(f)),
      }));
    case "add-issue":
      return state.issues.length >= MAX_ISSUE_LABELS
        ? state
        : { ...state, issues: [...state.issues, { key: newKey(), checkId: "", lines: "" }] };
    case "issue":
      return {
        ...state,
        issues: state.issues.map((i, n) => (n === action.index ? { ...i, ...action.patch } : i)),
      };
    case "remove-issue":
      return { ...state, issues: state.issues.filter((_, n) => n !== action.index) };
    case "replace":
      return action.form;
  }
}

const pageLinesOf = (state: LabelFormState, pages: readonly number[]) =>
  pages.map((pageNumber) => ({
    pageNumber,
    lines: (state.pages[pageNumber] ?? []).map((l) => ({
      cells: l.cells.map((c) => ({ field: c.field, text: c.text })),
      features: [...l.features],
    })),
  }));

/** The draft of the form, as `PUT …/label-draft` takes it (a loose shape, BR4.2). */
export function toDraft(state: LabelFormState, pages: readonly number[]): Record<string, unknown> {
  let labelledBill: Record<string, unknown> = {};
  if (state.labelledBill.trim() !== "") {
    try {
      const parsed = record(JSON.parse(state.labelledBill));
      labelledBill = parsed ?? { [UNPARSED_KEY]: state.labelledBill };
    } catch {
      labelledBill = { [UNPARSED_KEY]: state.labelledBill };
    }
  }
  return {
    schemaVersion: LABEL_ENVELOPE_VERSION,
    labelledBill,
    pageLines: pageLinesOf(state, pages),
    issueLabels: state.issues.map((i) => ({ checkId: i.checkId, lines: i.lines })),
  };
}

/** A problem the form found before submitting, with where it is. */
export interface FormProblem {
  readonly where: string;
  readonly text: TextKey;
}

/** Reads "1:3, 2:5" into line positions, or undefined when any pair is malformed. */
export function readPositions(text: string): { page: number; line: number }[] | undefined {
  const parts = text
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p !== "");
  const out: { page: number; line: number }[] = [];
  for (const part of parts) {
    const m = /^(\d{1,4}):(\d{1,4})$/.exec(part);
    if (!m) return undefined;
    out.push({ page: Number(m[1]), line: Number(m[2]) });
  }
  return out;
}

/**
 * The strict envelope of the form for `POST …/labels`, or its problems (frontend-components
 * section 5): the labelled bill is a JSON object, every page of the bill is present, each cell has
 * a field name and at most 2,000 characters, each issue names a check once and only lines that
 * exist on the bill's pages.
 */
export function toEnvelope(
  state: LabelFormState,
  pages: readonly number[],
):
  | { readonly ok: true; readonly envelope: Record<string, unknown> }
  | { readonly ok: false; readonly problems: readonly FormProblem[] } {
  const problems: FormProblem[] = [];
  if (pages.length === 0) problems.push({ where: "pageLines", text: "internal.label.no-pages" });
  let labelledBill: Record<string, unknown> | undefined;
  try {
    labelledBill = record(JSON.parse(state.labelledBill));
  } catch {
    labelledBill = undefined;
  }
  if (!labelledBill) problems.push({ where: "labelledBill", text: "internal.label.bill-json" });
  for (const page of pages) {
    for (const [i, line] of (state.pages[page] ?? []).entries()) {
      for (const [j, cell] of line.cells.entries()) {
        const where = `${page}:${i + 1}:${j + 1}`;
        if (!CELL_FIELD_PATTERN.test(cell.field)) {
          problems.push({ where, text: "internal.label.cell-field" });
        }
        if (cell.text.length > CELL_TEXT_MAX)
          problems.push({ where, text: "internal.label.cell-text" });
      }
    }
  }
  const seen = new Set<string>();
  const issueLabels = state.issues.map((issue, n) => {
    const where = `issue ${n + 1}`;
    if (!CHECK_ID_PATTERN.test(issue.checkId))
      problems.push({ where, text: "internal.label.check-id" });
    else if (seen.has(issue.checkId)) problems.push({ where, text: "internal.label.check-twice" });
    seen.add(issue.checkId);
    const lines = readPositions(issue.lines);
    if (!lines) {
      problems.push({ where, text: "internal.label.positions" });
      return { checkId: issue.checkId, lines: [] };
    }
    for (const at of lines) {
      const count = state.pages[at.page]?.length ?? 0;
      if (!pages.includes(at.page) || at.line < 1 || at.line > count) {
        problems.push({ where, text: "internal.label.position-missing" });
        break;
      }
    }
    return { checkId: issue.checkId, lines };
  });
  if (problems.length > 0) return { ok: false, problems };
  return {
    ok: true,
    envelope: {
      schemaVersion: LABEL_ENVELOPE_VERSION,
      labelledBill: labelledBill!,
      pageLines: pageLinesOf(state, pages),
      issueLabels,
    },
  };
}

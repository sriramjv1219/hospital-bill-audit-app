import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { ReadPageInput } from "@/contracts/types/interfaces/units";
import type { ExtractionResult, PageReading, ReadLine } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { log } from "@/contracts/server/log/logger";
import {
  ExtractionRecord,
  FAILURE_CODES,
  isRestrictedField,
  type StoredHeaderValue,
  type UnreadLine,
} from "@/units/bill-analysis/model/reading";
import type { AnalysisSettings } from "@/units/bill-analysis/model/settings";
import { pageFingerprint } from "@/units/bill-analysis/parse/fingerprint";
import { rowHasIndianScript } from "@/units/bill-analysis/parse/scripts";
import type { ReaderGateway } from "@/units/bill-analysis/reading/gateway";
import type { BillAnalysisStore } from "@/units/bill-analysis/store/billAnalysisStore";
import { pageEvent } from "@/units/bill-analysis/telemetry/events";
import type { IdentifierVault } from "@/units/bill-analysis/vault/identifierVault";

/** What `readPage` is built with. */
export interface ReadPageDeps {
  readonly store: BillAnalysisStore;
  readonly vault: IdentifierVault;
  readonly gateway: ReaderGateway;
  readonly settings: AnalysisSettings;
  readonly now?: () => Date;
  /** Told of every page read successfully, so the probe counts that minute as up (NFR3.2). */
  readonly onReadSucceeded?: () => void;
}

type FailureCode = (typeof FAILURE_CODES)[number];

/** The failure code a failed reading keeps; anything else the gateway returned is a refusal. */
function failureCodeOf(code: string): FailureCode {
  return (FAILURE_CODES as readonly string[]).includes(code)
    ? (code as FailureCode)
    : "READ_REJECTED";
}

/** The amount cell of a row, as printed: the `net` cell, else the last cell that holds digits. */
function amountText(row: ReadLine): string | undefined {
  const net = row.cells.find((cell) => cell.field === "net");
  if (net) return net.text;
  return [...row.cells].reverse().find((cell) => /\d/.test(cell.text))?.text;
}

/** The reader's own unread reason mapped to one of the three (entities.md UnreadLine). */
function unreadReason(text: string): UnreadLine["reason"] {
  if (/script|language|non-latin/i.test(text)) return "non-latin-script";
  if (/illegible|blur|smudge|unclear/i.test(text)) return "illegible";
  return "reader-reported";
}

/**
 * Moves every line holding an Indian-script character into the unread list, keeping only its
 * amount text, and maps the reader's own unread lines (BR1.4). Nothing else of such a line is
 * kept, so it can never reach a check.
 */
export function splitUnreadRows(reading: PageReading): {
  lineRows: ReadLine[];
  unreadLines: UnreadLine[];
} {
  const lineRows: ReadLine[] = [];
  const unreadLines: UnreadLine[] = reading.unreadLines.map((u) => ({
    position: u.position,
    reason: unreadReason(u.reason),
  }));
  for (const row of reading.lineItems) {
    if (!rowHasIndianScript(row.cells.map((cell) => cell.text))) {
      lineRows.push(row);
      continue;
    }
    const amount = amountText(row);
    unreadLines.push({
      position: row.position,
      reason: "non-latin-script",
      ...(amount !== undefined ? { amountText: amount } : {}),
    });
  }
  return { lineRows, unreadLines };
}

const isoSeconds = (date: Date) => date.toISOString().replace(/\.\d{3}Z$/, "Z");

/**
 * What a read page hands back for document-intake's types (CN-DI1): the printed title of page 1
 * of a file only, and whether the reader found hospital content. Neither is stored here: the title
 * goes back once to document-intake, which matches it and drops it (document-intake BR1.2, BR6.3).
 */
export function typeHints(
  reading: Pick<PageReading, "printedTitle" | "contentFound">,
  pageNumber: number,
): Pick<ExtractionResult, "printedTitle" | "contentFound"> {
  return {
    ...(pageNumber === 1 && reading.printedTitle ? { printedTitle: reading.printedTitle } : {}),
    ...(reading.contentFound !== undefined ? { contentFound: reading.contentFound } : {}),
  };
}

/**
 * W1, reading one page (functional-spec.md section 2; BR1.1 to BR1.7). The page goes only
 * through the unit's reader gateway. A reader failure stores a `failed` page and returns
 * `READ_FAILED`; a page below the legibility minimum stores `unreadable` with no values; a read
 * page keeps its values as printed, with Indian-script lines moved to the unread list and the six
 * restricted values sealed, and replaces any earlier reading of the page. Nothing from the page
 * reaches a log, a failure reason or a metric, and the page bytes are not kept.
 */
export async function readPage(
  deps: ReadPageDeps,
  input: ReadPageInput,
): Promise<Result<ExtractionResult>> {
  if (input.adapter !== deps.gateway) {
    return fail("VALIDATION_FAILED", "pages are read only through the unit's reader gateway");
  }
  const closed = await deps.store.isClosed(input.sessionId);
  if (!closed.ok) return closed;
  if (closed.value) return fail("SESSION_INVALID", "session deletion has started");

  const now = deps.now ?? (() => new Date());
  const startedAt = Date.now();
  const pageKind = deps.gateway.pageKind(input.pageImage) === "pdf" ? "pdf" : "ocr";
  const base = {
    schemaVersion: 1 as const,
    extractionId: newId("ExtractionId"),
    sessionId: input.sessionId,
    fileId: input.fileId,
    pageId: input.pageId,
    pageNumber: input.pageNumber,
    documentType: input.documentType,
    headerFields: [],
    lineRows: [],
    totals: [],
    dischargeSummaryFields: [],
    unreadLines: [],
  };

  const read = await deps.gateway.readPage({
    pageImage: input.pageImage,
    pageNumber: input.pageNumber,
    documentType: input.documentType,
  });
  if (!read.ok) {
    const stored = await store(deps, {
      ...base,
      state: "failed",
      failureCode: failureCodeOf(read.error.code),
      readAt: isoSeconds(now()),
    });
    log(pageEvent(pageKind, false), { durationMs: Date.now() - startedAt, code: read.error.code });
    if (!stored.ok) return stored;
    return fail("READ_FAILED", "page could not be read");
  }

  const reading = read.value;
  const kind = reading.readerName === "pdfjs-text" ? "pdf" : pageKind;
  const labels = { readerName: reading.readerName, readerVersion: reading.readerVersion };
  const pageOfPage = reading.pageOfPage ? { pageOfPage: reading.pageOfPage } : {};

  if (reading.legibility < deps.settings.pageLegibilityMin) {
    const stored = await store(deps, {
      ...base,
      ...labels,
      ...pageOfPage,
      state: "unreadable",
      legibility: reading.legibility,
      readAt: isoSeconds(now()),
    });
    if (!stored.ok) return stored;
    log(pageEvent(kind, true), { durationMs: Date.now() - startedAt, ...labels });
    return ok({
      extractionId: base.extractionId,
      pageId: input.pageId,
      state: "unreadable",
      lineCount: 0,
      legibility: reading.legibility,
      ...pageOfPage,
      ...labels,
    });
  }

  const header = await sealHeader(deps, input.sessionId, reading);
  if (!header.ok) return header;
  const { lineRows, unreadLines } = splitUnreadRows(reading);
  const stored = await store(deps, {
    ...base,
    ...labels,
    ...pageOfPage,
    state: "read",
    legibility: reading.legibility,
    pageFingerprint: pageFingerprint(reading),
    headerFields: header.value,
    lineRows,
    totals: reading.totals,
    dischargeSummaryFields: reading.dischargeSummaryFields,
    unreadLines,
    readAt: isoSeconds(now()),
  });
  if (!stored.ok) return stored;
  log(pageEvent(kind, true), {
    durationMs: Date.now() - startedAt,
    count: lineRows.length,
    ...labels,
  });
  deps.onReadSucceeded?.();
  return ok({
    extractionId: base.extractionId,
    pageId: input.pageId,
    state: "read",
    lineCount: lineRows.length,
    legibility: reading.legibility,
    ...pageOfPage,
    ...labels,
    ...typeHints(reading, input.pageNumber),
  });
}

/** Seals the restricted header values (BR1.7); every other value is kept as printed. */
async function sealHeader(
  deps: ReadPageDeps,
  sessionId: ReadPageInput["sessionId"],
  reading: PageReading,
): Promise<Result<StoredHeaderValue[]>> {
  const out: StoredHeaderValue[] = [];
  for (const value of reading.headerFields) {
    if (!isRestrictedField(value.field)) {
      out.push(value);
      continue;
    }
    const sealed = await deps.vault.seal(sessionId, value.field, value.text);
    if (!sealed.ok) return sealed;
    out.push({
      field: value.field,
      sealed: sealed.value,
      confidence: value.confidence,
      position: value.position,
    });
  }
  return ok(out);
}

/** Checks the record's shape strictly, then writes it (conditional on the session's marker). */
async function store(deps: ReadPageDeps, record: unknown): Promise<Result<void>> {
  const checked = ExtractionRecord.safeParse(record);
  if (!checked.success) return fail("INTERNAL", "page reading did not match its stored shape");
  return deps.store.putPageReading(checked.data);
}

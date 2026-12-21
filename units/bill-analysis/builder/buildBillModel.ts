import "server-only";
import type { Result } from "@/contracts/types/errors";
import type {
  BillDocumentId,
  CaseId,
  DocumentId,
  FileId,
  LineId,
  SessionId,
} from "@/contracts/types/ids";
import type {
  BuildBillModelAnswer,
  BuildBillModelInput,
  DuplicatePagePair,
} from "@/contracts/types/interfaces/units";
import type { ConsistencyIssue } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { log, logFault } from "@/contracts/server/log/logger";
import {
  BILL_MODEL_SCHEMA_VERSION,
  type BillDocument,
  type BillLine,
  type BillModel,
  type CaseRecord,
  type ConsistencyIssueRecord,
  type UnreadLineRecord,
} from "@/units/bill-analysis/model/billModel";
import type { ExtractionRecord } from "@/units/bill-analysis/model/reading";
import type { AnalysisSettings } from "@/units/bill-analysis/model/settings";
import {
  readSnapshotContent,
  type ReferenceItems,
} from "@/units/bill-analysis/model/snapshotContent";
import { matchClinicalSummary } from "@/units/bill-analysis/views/clinicalTerms";
import { deriveAgeBand } from "@/units/bill-analysis/builder/ageBand";
import { buildCaseDetails } from "@/units/bill-analysis/builder/caseDetails";
import {
  arithmeticIssues,
  carryResolved,
  dateIssues,
  stageIssue,
  unmatchedIssues,
  type IssueDraft,
} from "@/units/bill-analysis/builder/consistency";
import { groupDocuments } from "@/units/bill-analysis/builder/documents";
import { buildDocumentLines, type DocumentDraft } from "@/units/bill-analysis/builder/lines";
import {
  matchOf,
  refreshLine,
  withMatch,
  type MatchContext,
} from "@/units/bill-analysis/builder/lineState";
import { indexCatalogue, type CatalogueIndex } from "@/units/bill-analysis/builder/matching";
import {
  findDuplicatePages,
  orderPages,
  type PageInBuild,
} from "@/units/bill-analysis/builder/pages";
import { placeBills } from "@/units/bill-analysis/builder/primary";
import {
  anyGateFieldLow,
  applyCaseFields,
  reapplyCorrections,
  resolveBillStage,
} from "@/units/bill-analysis/builder/reapply";
import {
  buildClinicalSummary,
  buildImplantEvidence,
  buildPackageTerms,
  buildReceipts,
} from "@/units/bill-analysis/builder/supporting";
import {
  caseTotalOf,
  markCarriedIn,
  totalBasisOf,
  unassessedOf,
} from "@/units/bill-analysis/builder/totals";
import type { CatalogueCache } from "@/units/bill-analysis/builder/catalogueCache";
import { compareIdentities } from "@/units/bill-analysis/checks/document/doc03";
import type { BillAnalysisStore } from "@/units/bill-analysis/store/billAnalysisStore";
import type { BillModelRepository } from "@/units/bill-analysis/store/billModelRepository";
import type { KeyRing } from "@/units/bill-analysis/vault/keyRing";

/** What `buildBillModel` is built with. */
export interface BuildDeps {
  readonly store: BillAnalysisStore;
  readonly repository: BillModelRepository;
  /** The identifier key ring, for the age band and the DOC-03 comparison only (BR1.7). */
  readonly ring: KeyRing;
  readonly now?: () => Date;
  /** The catalogue maps by snapshot version, shared with line corrections (BR5.7). */
  readonly catalogues?: CatalogueCache;
}

const isoSeconds = (date: Date) => date.toISOString().replace(/\.\d{3}Z$/, "Z");

/** The contracts shape of an issue (CN-8): its kind, keys and the fields it names, never values. */
export function issueOut(issue: ConsistencyIssueRecord): ConsistencyIssue {
  return {
    kind: issue.kind,
    issueId: issue.issueId,
    ...(issue.checkId ? { checkId: issue.checkId } : {}),
    fileIds: issue.fileIds,
    lineIds: issue.lineIds,
    fields: issue.fields,
    resolved: issue.resolved,
  };
}

/** The lines of every bill document, matched and detailed, with their IDs (W2 steps 5 to 7). */
function assembleLines(
  drafts: readonly DocumentDraft[],
  documents: readonly BillDocument[],
  context: Omit<MatchContext, "implantLineCount">,
  previousLineIds: ReadonlyMap<string, LineId>,
  caseId: CaseId,
  settings: AnalysisSettings,
): BillLine[] {
  const raw: { line: BillLine; printed: DocumentDraft["lines"][number]["printedImplant"] }[] = [];
  drafts.forEach((draft, i) => {
    const doc = documents[i];
    for (const d of draft.lines) {
      const { printedImplant, ...rest } = d;
      const line: BillLine = {
        ...rest,
        lineId: previousLineIds.get(d.lineKey) ?? newId("LineId"),
        caseId,
        billDocumentId: doc.billDocumentId,
        descriptionConfirmed: false,
        matchStatus: "unmatched",
        category: "Other",
        confidence: 0,
        toConfirm: false,
        confirmed: false,
        correctedByUser: false,
      };
      raw.push({ line, printed: printedImplant });
    }
  });
  const matches = raw.map(({ line }) => matchOf(line, { ...context, implantLineCount: 0 }));
  const implantLineCount = matches.filter(
    (m) => m.entry?.kind === "implant" || m.category === "Implants & Devices",
  ).length;
  const full: MatchContext = { ...context, implantLineCount };
  return raw.map(({ line, printed }, i) =>
    refreshLine(withMatch(line, matches[i], full, printed), settings, false),
  );
}

/** The pages case details are read from, in order: the primary bill, other bills, the summary. */
function detailSources(
  drafts: readonly DocumentDraft[],
  primaryIndex: number | undefined,
  summary: readonly PageInBuild[],
): PageInBuild[] {
  const primary = primaryIndex !== undefined ? drafts[primaryIndex].group.pages : [];
  const others = drafts.flatMap((d, i) => (i === primaryIndex ? [] : d.group.pages));
  return [...primary, ...others, ...summary];
}

/** The texts of values as read that parsed, in reading order. */
function readTexts(list: readonly { readonly value?: string }[] | undefined): string[] {
  return (list ?? []).flatMap((v) => (v.value !== undefined ? [v.value] : []));
}

/**
 * The readings as document-intake now sees them (CN-DI1; document-intake BR11.1): with `documents`
 * given, a removed file's readings are left out and each listed file takes its listed type in
 * place of the one recorded at reading; the map gives each listed file's document. Without it the
 * readings are used as recorded.
 */
export function currentReadings(
  readings: readonly ExtractionRecord[],
  documents: BuildBillModelInput["documents"],
): { readings: ExtractionRecord[]; documentOf?: Map<FileId, DocumentId> } {
  if (!documents) return { readings: [...readings] };
  const listed = new Map(documents.map((d) => [d.fileId, d]));
  const documentOf = new Map<FileId, DocumentId>();
  for (const d of documents) if (!d.removed) documentOf.set(d.fileId, d.documentId);
  const current = readings.flatMap((record) => {
    const entry = listed.get(record.fileId);
    if (!entry) return [record];
    if (entry.removed) return [];
    return [{ ...record, documentType: entry.documentType }];
  });
  return { readings: current, documentOf };
}

/** What one composition gives: the model, and the duplicate pairs it found (CN-DI1). */
interface Composed {
  readonly model: BillModel;
  readonly duplicatePages: DuplicatePagePair[];
}

/** Builds the whole model in memory from the readings, the snapshot and the previous model. */
async function compose(
  deps: BuildDeps,
  input: BuildBillModelInput,
  readings: readonly ExtractionRecord[],
  previous: BillModel | undefined,
  index: CatalogueIndex,
  settings: AnalysisSettings,
  terms: Pick<ReferenceItems, "procedureTerms" | "diagnosisTerms"> = {},
): Promise<Result<Composed>> {
  const sessionId = input.sessionId;
  const caseId = previous?.case.caseId ?? newId("CaseId");
  const tolerance = settings.calculationTolerancePaise;

  // Steps 2 to 4: pages in order, duplicate pages, documents (by document-intake's documents
  // when it listed them, CN-DI1).
  const current = currentReadings(readings, input.documents);
  const pages = orderPages(current.readings, current.documentOf);
  const duplicates = findDuplicatePages(pages, settings);
  const { bills, supporting } = groupDocuments(duplicates.kept, {
    byDocument: input.documents !== undefined,
  });

  // Steps 5 and 6: lines and values.
  const drafts = bills.map((group) => buildDocumentLines(group, settings));

  // Step 10 (decided before the documents are assembled, as it sets their roles).
  const billStage = resolveBillStage(
    input.billStage,
    previous?.inputBillStage,
    previous?.caseConfirmation?.fields.billStage,
  );
  const placement = placeBills(
    drafts.map((d) => ({
      documentType: d.group.documentType,
      role: d.group.role,
      ...(d.billDate ? { billDate: d.billDate } : {}),
      ...(d.periodTo ? { periodTo: d.periodTo } : {}),
    })),
    billStage,
  );

  // Step 9: case details, read before the family's confirmation is re-applied.
  const summaryPages = supporting.get("discharge-summary") ?? [];
  const sources = detailSources(drafts, placement.primaryIndex, summaryPages);
  const insurerApproved = drafts.some((d) => d.totals.insurerApproved?.value !== undefined);
  const details = buildCaseDetails(sources, insurerApproved, settings);

  const previousDocIds = new Map<string, BillDocumentId>(
    (previous?.billDocuments ?? []).map((d) => [d.documentKey, d.billDocumentId]),
  );
  const documents: BillDocument[] = drafts.map((draft, i) => ({
    billDocumentId: previousDocIds.get(draft.group.documentKey) ?? newId("BillDocumentId"),
    caseId,
    documentKey: draft.group.documentKey,
    documentType: draft.group.documentType,
    fileIds: [...draft.group.fileIds],
    ...placement.placements[i],
    isSummaryBill: draft.isSummaryBill,
    ...(draft.group.billNumber ? { billNumber: draft.group.billNumber.slice(0, 200) } : {}),
    ...(draft.billDate ? { billDate: draft.billDate } : {}),
    ...(draft.periodFrom ? { periodFrom: draft.periodFrom } : {}),
    ...(draft.periodTo ? { periodTo: draft.periodTo } : {}),
    unassessedAmount: 0,
    totalBasis: "none",
    totals: draft.totals,
  }));

  // Steps 7 and 8: supporting records, then standard descriptions and categories.
  const implantEvidence = buildImplantEvidence(caseId, supporting, settings);
  const context: Omit<MatchContext, "implantLineCount"> = {
    index,
    ...(details.hospitalName?.value ? { hospital: details.hospitalName.value } : {}),
    evidence: implantEvidence,
  };
  const previousLineIds = new Map<string, LineId>(
    (previous?.lines ?? []).map((l) => [l.lineKey, l.lineId]),
  );
  const built = assembleLines(drafts, documents, context, previousLineIds, caseId, settings);
  const implantLineCount = built.filter((l) => l.category === "Implants & Devices").length;

  // Step 12, before the totals so the family's corrected amounts count in them.
  const { lines, kept } = reapplyCorrections(
    built,
    previous?.lineCorrections ?? [],
    { ...context, implantLineCount },
    settings,
  );
  const unread: UnreadLineRecord[] = drafts.flatMap((draft, i) =>
    draft.unread.map((u) => ({ ...u, billDocumentId: documents[i].billDocumentId })),
  );

  // Step 11: carried-in bills, each checked bill's basis and unassessed amount, the case total.
  markCarriedIn(documents, lines, tolerance);
  for (const doc of documents) {
    const own = lines.filter((l) => l.billDocumentId === doc.billDocumentId);
    const ownUnread = unread.filter((u) => u.billDocumentId === doc.billDocumentId);
    doc.totalBasis = ownUnread.length === 0 ? totalBasisOf(doc.totals, own, tolerance) : "none";
    doc.unassessedAmount = doc.checked ? unassessedOf(doc.totals, own, ownUnread, tolerance) : 0;
  }
  const caseTotal = caseTotalOf(documents);
  const unassessedAmount = documents.reduce(
    (sum, d) => sum + (d.checked ? d.unassessedAmount : 0),
    0,
  );

  const paymentReceipts = buildReceipts(caseId, supporting.get("payment-receipt") ?? [], settings);
  const clinicalSummary = buildClinicalSummary(caseId, summaryPages, settings);
  const billPages = drafts.flatMap((d) => d.group.pages);
  const packageTerms = buildPackageTerms(caseId, supporting, billPages, settings);

  // Step 9 continued: the age band, from the sealed printed age (BR3.10; ageBand.ts).
  const band = await deriveAgeBand(deps.ring, sessionId, sources, settings);
  if (!band.ok) return band;

  // Step 13: consistency, on the documents as read.
  const identityDocuments = [
    ...drafts.flatMap((d) =>
      d.group.fileIds.map((fileId) => ({
        fileId,
        pages: d.group.pages.filter((p) => p.record.fileId === fileId),
      })),
    ),
    ...[...new Set(summaryPages.map((p) => p.record.fileId))].map((fileId) => ({
      fileId,
      pages: summaryPages.filter((p) => p.record.fileId === fileId),
    })),
  ];
  const identity = await compareIdentities(deps.ring, sessionId, identityDocuments, settings);
  if (!identity.ok) return identity;

  // Step 12 continued: the family's case details and stage, then the confirmation gate (BR3.11).
  const confirmation = previous?.caseConfirmation;
  const confirmedDetails = confirmation ? applyCaseFields(details, confirmation.fields) : details;
  const caseRecord: CaseRecord = {
    caseId,
    sessionId,
    ...confirmedDetails,
    ...(billStage ? { billStage } : {}),
    ...(band.value ? { patientAgeBand: band.value } : {}),
    detailsConfirmed: confirmation !== undefined && !anyGateFieldLow(confirmedDetails, settings),
    billStageMismatch: placement.billStageMismatch,
    ...(caseTotal !== undefined ? { caseTotal } : {}),
    unassessedAmount,
    ruleLibraryVersion: input.snapshot.ruleLibraryVersion,
    referenceDataVersions: { ...input.snapshot.referenceDataVersions },
    builtAt: isoSeconds((deps.now ?? (() => new Date()))()),
  };

  const raised: IssueDraft[] = [
    ...duplicates.issues,
    ...stageIssue(placement.billStageMismatch, documents),
    ...unmatchedIssues(documents, lines),
    ...identity.value,
    ...dateIssues(details, clinicalSummary, settings),
    ...arithmeticIssues(documents, lines, unread, settings),
  ];
  const issues = [...raised, ...carryResolved(previous?.consistencyIssues ?? [], raised, lines)];

  const model: BillModel = {
    schemaVersion: BILL_MODEL_SCHEMA_VERSION,
    kind: "bill-model",
    case: caseRecord,
    billDocuments: documents,
    lines,
    unreadLines: unread,
    paymentReceipts,
    ...(clinicalSummary ? { clinicalSummary } : {}),
    clinicalTerms: matchClinicalSummary(
      {
        procedures: readTexts(clinicalSummary?.procedures),
        diagnoses: readTexts(clinicalSummary?.diagnosis),
      },
      terms,
    ),
    ...(packageTerms ? { packageTerms } : {}),
    implantEvidence,
    consistencyIssues: issues.map((issue) => ({ ...issue, caseId })),
    lineCorrections: kept,
    ...(confirmation ? { caseConfirmation: confirmation } : {}),
    ...(input.billStage ? { inputBillStage: input.billStage } : {}),
    settings,
  };
  return ok({ model, duplicatePages: duplicates.pairs.map((pair) => ({ ...pair })) });
}

/** The files of the bill documents marked summary-only, in document order (CN-DI1). */
export function summaryBillFileIdsOf(model: Pick<BillModel, "billDocuments">): FileId[] {
  return [...new Set(model.billDocuments.filter((d) => d.isSummaryBill).flatMap((d) => d.fileIds))];
}

/**
 * W2, building the bill model (functional-spec.md section 4). Deterministic: the same readings,
 * corrections, snapshot and clock give the same model, because a rebuild keeps the case ID, the
 * bill document IDs and the line IDs by key (BR3.1, BR3.2). The model is built in memory and
 * written whole in one conditional write; if anything fails or faults, nothing is stored, the
 * previous model stays, and the result is `INTERNAL` (FR7.3). Refused with `SESSION_INVALID`
 * once the session's deletion has started. Nothing from a bill reaches a log: the events carry a
 * duration and counts only.
 */
export async function buildBillModel(
  deps: BuildDeps,
  input: BuildBillModelInput,
): Promise<Result<BuildBillModelAnswer>> {
  const startedAt = Date.now();
  const sessionId: SessionId = input.sessionId;
  const closed = await deps.store.isClosed(sessionId);
  if (!closed.ok) return closed;
  if (closed.value) return fail("SESSION_INVALID", "session deletion has started");
  const content = readSnapshotContent(input.snapshot);
  if (!content.ok) return content;
  const readings = await deps.store.listPageReadings(sessionId);
  if (!readings.ok) return readings;
  const indexed = deps.catalogues
    ? deps.catalogues.indexFor(input.snapshot)
    : ok(indexCatalogue(content.value.catalogue));
  if (!indexed.ok) return indexed;
  const index = indexed.value;

  const result = await deps.repository.change(sessionId, async (previous) => {
    try {
      const composed = await compose(
        deps,
        input,
        readings.value,
        previous,
        index,
        content.value.settings,
        content.value.referenceItems ?? {},
      );
      return composed.ok ? ok({ model: composed.value.model, value: composed.value }) : composed;
    } catch (error) {
      logFault("unit.fault", error);
      return fail("INTERNAL", "the bill model could not be built");
    }
  });
  if (!result.ok) return result;
  const { model, duplicatePages } = result.value;
  const unmatched = model.lines.filter((l) => l.matchStatus === "unmatched").length;
  log("bill_model.build", {
    durationMs: Date.now() - startedAt,
    count: model.billDocuments.length,
  });
  log("bill_model.lines", { count: model.lines.length });
  log("bill_model.unmatched", { count: unmatched });
  return ok({
    caseId: model.case.caseId,
    consistencyIssues: model.consistencyIssues.filter((i) => !i.resolved).map(issueOut),
    duplicatePages,
    summaryBillFileIds: summaryBillFileIdsOf(model),
  });
}

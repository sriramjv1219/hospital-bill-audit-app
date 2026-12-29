// The family store (NFR8.1, NFR8.3; BR2.5, BR2.8, BR2.9, BR12.3; frontend-components section 2):
// a reducer over every field of the store table. `JourneyProvider` is its only holder; screens read
// it with selectors and change it through these actions. Nothing here touches browser storage.
import type {
  CaseView,
  GeneratedLetter,
  LinesView,
  Progress,
  ReportContent,
} from "@/contracts/types/shapes";
import type { FileRowModel } from "@/units/family-ui/upload/fileStatus";

export type { FileRowModel, FileStatus } from "@/units/family-ui/upload/fileStatus";

/** What this tab knows of the session (BR1.8): none, live with no real progress, or live. */
export type SessionKnown = "none" | "empty" | "live";

/** The upload engine's state (Step 24 fills it). */
export interface UploadsState {
  readonly files: readonly FileRowModel[];
  /** True while every file of the check was added from this tab (no reload since, BR4.2). */
  readonly knowsAllFiles: boolean;
}

/** A rating shown from memory (W18 step 4). */
export interface RatingMemo {
  readonly rating: "helpful" | "not-helpful" | "wrong";
  readonly reason?: string;
}

/** An opened letter and the family's edited body (W21). */
export interface LetterMemo {
  readonly letter: GeneratedLetter;
  readonly edited?: string;
}

/** Whether the report is waiting: still checking, or updating after a change (W16, W17). */
export type Waiting = "none" | "still-checking" | "updating";

/** The filter the Lines screen opens with: all lines, or only the held ones ("Fix a line"). */
export type LinesStartFilter = "all" | "needs-look";

/** The file-ID rebuild state (security design section 10; Infrastructure Design R-07). */
export type IdState = "not-read" | "read";

/** The offline message a held move or an offline return shows (Step 46, performance design 8). */
export type OfflineNotice = "report-kept" | "work-kept";

/** The whole store (frontend-components section 2, plus `caseSubmitted`, `checkFileIds`, R-07). */
export interface JourneyState {
  readonly noticeSeen: boolean;
  readonly sessionKnown: SessionKnown;
  readonly consentAnswered: boolean;
  readonly declarationAnswered: boolean;
  readonly betaAgreed: boolean;
  readonly uploads: UploadsState;
  readonly cameraTipsHidden: boolean;
  readonly estimateStart?: number;
  readonly job?: Progress;
  readonly caseView?: CaseView;
  readonly linesView?: LinesView;
  readonly linesReturnTo?: "/confirm" | "/report";
  /** The filter `/report/lines` opens with (a waiting check's "Fix a line" opens the held lines). */
  readonly linesFilter?: LinesStartFilter;
  /** lineId → field → the value it replaced (paise or text), for Undo (BR6.6). */
  readonly replacedValues: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly report?: ReportContent;
  readonly previous?: ReportContent;
  readonly detailsNeeded: boolean;
  readonly caseSubmitted: boolean;
  readonly disputePack?: ReportContent;
  readonly waiting: Waiting;
  readonly letters: Readonly<Record<string, LetterMemo>>;
  readonly ratings: Readonly<Record<string, RatingMemo>>;
  readonly panel?: string;
  readonly notice?: string;
  readonly save: { readonly savedRevision?: number };
  readonly checkFileIds: readonly string[];
  readonly idState?: IdState;
  readonly visibleSinceLoad: boolean;
  /** The offline message, while a move was held or the return check lifted as offline (Step 46). */
  readonly offline?: OfflineNotice;
  /** True once files from another check were taken off `/upload` (R-12, Step 45). */
  readonly otherCheckFile: boolean;
}

/** A fresh tab: no flags, no data. */
export const INITIAL_STATE: JourneyState = Object.freeze({
  noticeSeen: false,
  sessionKnown: "none",
  consentAnswered: false,
  declarationAnswered: false,
  betaAgreed: false,
  uploads: { files: [], knowsAllFiles: false },
  cameraTipsHidden: false,
  replacedValues: {},
  detailsNeeded: false,
  caseSubmitted: false,
  waiting: "none",
  letters: {},
  ratings: {},
  save: {},
  checkFileIds: [],
  visibleSinceLoad: false,
  otherCheckFile: false,
});

/** The store's actions. */
export type JourneyAction =
  | { readonly type: "notice-seen" }
  | { readonly type: "session-known"; readonly value: SessionKnown }
  | { readonly type: "consent-answered" }
  | { readonly type: "declaration-answered" }
  | { readonly type: "beta-agreed"; readonly agreed: boolean }
  | { readonly type: "uploads"; readonly uploads: UploadsState }
  | { readonly type: "camera-tips-hidden" }
  | { readonly type: "estimate-start"; readonly at?: number }
  | { readonly type: "job"; readonly job: Progress }
  | { readonly type: "case-view"; readonly caseView: CaseView }
  | { readonly type: "lines-view"; readonly linesView: LinesView }
  | {
      readonly type: "lines-return-to";
      readonly to: "/confirm" | "/report";
      readonly filter?: LinesStartFilter;
    }
  | {
      readonly type: "replaced-value";
      readonly lineId: string;
      readonly field: string;
      readonly value?: string;
    }
  | { readonly type: "report"; readonly report: ReportContent; readonly notice?: string }
  | { readonly type: "report-refresh"; readonly report: ReportContent }
  | { readonly type: "details-needed"; readonly value: boolean }
  | { readonly type: "case-submitted" }
  | { readonly type: "dispute-pack"; readonly report?: ReportContent }
  | { readonly type: "waiting"; readonly value: Waiting }
  | { readonly type: "letter"; readonly letterType: string; readonly memo?: LetterMemo }
  | { readonly type: "rating"; readonly findingId: string; readonly memo?: RatingMemo }
  | { readonly type: "panel"; readonly findingId?: string }
  | { readonly type: "notice"; readonly text?: string }
  | { readonly type: "saved"; readonly revision: number }
  | { readonly type: "check-file-ids"; readonly ids: readonly string[] }
  | { readonly type: "file-id-added"; readonly fileId: string }
  | { readonly type: "file-id-removed"; readonly fileId: string }
  | { readonly type: "id-state"; readonly value: IdState }
  | { readonly type: "visible"; readonly value: boolean }
  | { readonly type: "offline"; readonly notice?: OfflineNotice }
  | {
      readonly type: "other-check-dropped";
      readonly ids: readonly string[];
      readonly dropped: boolean;
    }
  | { readonly type: "pagehide" }
  | { readonly type: "end" };

/**
 * The bill data a `pagehide` wipes (BR1.5, BR2.9): everything but the flags that hold no bill data
 * (`noticeSeen`, `cameraTipsHidden`), what the tab knows of the session and its own answers, the
 * Lines return address and the save record. In-flight upload sends stop with it (Step 24).
 */
function wipeBillData(state: JourneyState): JourneyState {
  return {
    ...INITIAL_STATE,
    noticeSeen: state.noticeSeen,
    cameraTipsHidden: state.cameraTipsHidden,
    sessionKnown: state.sessionKnown,
    consentAnswered: state.consentAnswered,
    declarationAnswered: state.declarationAnswered,
    betaAgreed: state.betaAgreed,
    ...(state.linesReturnTo ? { linesReturnTo: state.linesReturnTo } : {}),
    ...(state.linesFilter ? { linesFilter: state.linesFilter } : {}),
    save: state.save,
  };
}

/** Every field wiped at an ending (BR12.3): only the flags that hold no bill data stay. */
function wipeAll(state: JourneyState): JourneyState {
  return {
    ...INITIAL_STATE,
    noticeSeen: state.noticeSeen,
    cameraTipsHidden: state.cameraTipsHidden,
  };
}

function without<T>(record: Readonly<Record<string, T>>, key: string): Record<string, T> {
  const copy = { ...record };
  delete copy[key];
  return copy;
}

/** The reducer. Pure: no timers, no network, no storage. */
export function journeyReducer(state: JourneyState, action: JourneyAction): JourneyState {
  switch (action.type) {
    case "notice-seen":
      return { ...state, noticeSeen: true };
    case "session-known":
      return { ...state, sessionKnown: action.value };
    case "consent-answered":
      return { ...state, consentAnswered: true };
    case "declaration-answered":
      return { ...state, declarationAnswered: true };
    case "beta-agreed":
      return { ...state, betaAgreed: action.agreed };
    case "uploads":
      return { ...state, uploads: action.uploads };
    case "camera-tips-hidden":
      return { ...state, cameraTipsHidden: true };
    case "estimate-start": {
      const next = { ...state };
      if (action.at === undefined) delete (next as { estimateStart?: number }).estimateStart;
      else (next as { estimateStart?: number }).estimateStart = action.at;
      return next;
    }
    case "job":
      return { ...state, job: action.job };
    case "case-view":
      return { ...state, caseView: action.caseView };
    case "lines-view":
      return { ...state, linesView: action.linesView };
    case "lines-return-to":
      return { ...state, linesReturnTo: action.to, linesFilter: action.filter ?? "all" };
    case "replaced-value": {
      const line = { ...(state.replacedValues[action.lineId] ?? {}) };
      if (action.value === undefined) delete line[action.field];
      else line[action.field] = action.value;
      const replacedValues = Object.keys(line).length
        ? { ...state.replacedValues, [action.lineId]: line }
        : without(state.replacedValues, action.lineId);
      return { ...state, replacedValues };
    }
    case "report": {
      // Only a full report is "the report" (BR6.10): a first-look answer sets `detailsNeeded` and
      // keeps what is shown. A full report with a greater revision moves the shown one to
      // `previous` (BR6.5); the notice is worked out by the caller (Step 32) and passed in.
      if (action.report.purpose !== "full") return { ...state, detailsNeeded: true };
      const newer = state.report === undefined || action.report.revision > state.report.revision;
      if (!newer) return state;
      const next: JourneyState = {
        ...state,
        report: action.report,
        detailsNeeded: false,
        waiting: "none",
        ...(state.report ? { previous: state.report } : {}),
      };
      return action.notice === undefined ? next : { ...next, notice: action.notice };
    }
    case "report-refresh":
      // The same revision read again (after a mark, W18 step 3): the marks, Top 3, checklist and
      // desk summary follow it; nothing moves to `previous` and no notice is worked out.
      if (action.report.purpose !== "full" || state.report?.revision !== action.report.revision) {
        return state;
      }
      return { ...state, report: action.report };
    case "details-needed":
      return { ...state, detailsNeeded: action.value };
    case "case-submitted":
      // `PUT /case` answered 202 (FD R-02): every later run is full, so the details are no longer
      // needed (NFR Design section 11).
      return { ...state, caseSubmitted: true, detailsNeeded: false };
    case "dispute-pack": {
      const next = { ...state };
      if (action.report) (next as { disputePack?: ReportContent }).disputePack = action.report;
      else delete (next as { disputePack?: ReportContent }).disputePack;
      return next;
    }
    case "waiting":
      return { ...state, waiting: action.value };
    case "letter":
      return {
        ...state,
        letters: action.memo
          ? { ...state.letters, [action.letterType]: action.memo }
          : without(state.letters, action.letterType),
      };
    case "rating":
      return {
        ...state,
        ratings: action.memo
          ? { ...state.ratings, [action.findingId]: action.memo }
          : without(state.ratings, action.findingId),
      };
    case "panel": {
      const next = { ...state };
      if (action.findingId) (next as { panel?: string }).panel = action.findingId;
      else delete (next as { panel?: string }).panel;
      return next;
    }
    case "notice": {
      const next = { ...state };
      if (action.text) (next as { notice?: string }).notice = action.text;
      else delete (next as { notice?: string }).notice;
      return next;
    }
    case "saved":
      return { ...state, save: { savedRevision: action.revision } };
    case "check-file-ids":
      return { ...state, checkFileIds: [...new Set(action.ids)], idState: "read" };
    case "file-id-added":
      // A 201 on `POST /uploads` (Step 24): the file belongs to this tab's check. The rebuild state
      // (`idState`) is not touched: only the listing read sets it (Infrastructure Design R-07).
      return state.checkFileIds.includes(action.fileId)
        ? state
        : { ...state, checkFileIds: [...state.checkFileIds, action.fileId] };
    case "file-id-removed":
      return { ...state, checkFileIds: state.checkFileIds.filter((id) => id !== action.fileId) };
    case "id-state":
      return { ...state, idState: action.value };
    case "visible":
      return { ...state, visibleSinceLoad: action.value };
    case "offline": {
      const next = { ...state };
      if (action.notice) (next as { offline?: OfflineNotice }).offline = action.notice;
      else delete (next as { offline?: OfflineNotice }).offline;
      return next;
    }
    case "other-check-dropped":
      // R-12 (Step 45): every piece of check data is dropped as from another check; the upload
      // rows are the engine's (it keeps only never-announced files) and the fresh listing's IDs
      // are recorded, so the rebuild is done.
      return {
        ...wipeBillData(state),
        uploads: state.uploads,
        visibleSinceLoad: state.visibleSinceLoad,
        checkFileIds: [...new Set(action.ids)],
        idState: "read",
        otherCheckFile: action.dropped,
      };
    case "pagehide":
      return wipeBillData(state);
    case "end":
      return wipeAll(state);
  }
}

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

/** What this tab knows of the session (BR1.8): none, live with no real progress, or live. */
export type SessionKnown = "none" | "empty" | "live";

/** The upload screen's file status (frontend-components M3; Step 24 drives it). */
export type FileStatus =
  | { readonly kind: "hashing" }
  | { readonly kind: "sending"; readonly percent: number }
  | { readonly kind: "paused" }
  | { readonly kind: "unfinished" }
  | { readonly kind: "splitting" }
  | { readonly kind: "locked"; readonly attemptsLeft?: number }
  | { readonly kind: "done"; readonly pages: number; readonly type: string }
  | { readonly kind: "released"; readonly pages: number; readonly type: string }
  | { readonly kind: "refused"; readonly code: string };

/** One row of the upload list. `name` is held for this tab only and never sent in a log. */
export interface FileRowModel {
  readonly localKey: string;
  readonly fileId?: string;
  readonly name?: string;
  readonly sizeBytes: number;
  readonly mediaKind?: "photo" | "pdf";
  readonly groupingKey?: string;
  readonly status: FileStatus;
}

/** The upload engine's state (Step 24 fills it). */
export interface UploadsState {
  readonly files: readonly FileRowModel[];
  /** True once the tab has read the full listing, so it knows every file of the check. */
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

/** The file-ID rebuild state (security design section 10; Infrastructure Design R-07). */
export type IdState = "not-read" | "read";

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
  | { readonly type: "lines-return-to"; readonly to: "/confirm" | "/report" }
  | {
      readonly type: "replaced-value";
      readonly lineId: string;
      readonly field: string;
      readonly value?: string;
    }
  | { readonly type: "report"; readonly report: ReportContent; readonly notice?: string }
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
  | { readonly type: "file-id-removed"; readonly fileId: string }
  | { readonly type: "id-state"; readonly value: IdState }
  | { readonly type: "visible"; readonly value: boolean }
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
      return { ...state, linesReturnTo: action.to };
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
    case "details-needed":
      return { ...state, detailsNeeded: action.value };
    case "case-submitted":
      return { ...state, caseSubmitted: true };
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
    case "file-id-removed":
      return { ...state, checkFileIds: state.checkFileIds.filter((id) => id !== action.fileId) };
    case "id-state":
      return { ...state, idState: action.value };
    case "visible":
      return { ...state, visibleSinceLoad: action.value };
    case "pagehide":
      return wipeBillData(state);
    case "end":
      return wipeAll(state);
  }
}

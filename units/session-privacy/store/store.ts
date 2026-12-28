import "@/units/session-privacy/boundary";
import type { ErrorCode, Result } from "@/contracts/types/errors";
import type { BetaConsentId, SessionId } from "@/contracts/types/ids";
import type { Relationship } from "@/contracts/types/shapes";
import type { Deadline } from "@/contracts/server/deadline";
import { fail } from "@/contracts/server/errors/result";
import type { Millis } from "@/units/session-privacy/boundary";

/*
 * The session store port (code-generation Step 9; entities.md; security-design section 1;
 * reliability-design sections 3, 4 and 9; BR1.5, BR1.6, BR6.6; NFR3.11; Q3 A). Two stores answer it
 * with the same decisions: the in-memory store (test, skeleton and reader-test profiles) and the
 * PostgreSQL store (launch, and the database tests). Instants are milliseconds from the injected
 * clock and are passed in by the caller, so both stores decide on the same time and a test sets it
 * exactly.
 *
 * - **Family writes** are conditional on `state = ACTIVE` and on the revision the caller read, and
 *   raise the revision. A changed revision answers `conflict` (read again and decide again, at most
 *   {@link MAX_REDECIDES} times, through {@link writeWithRedecide}); a session that is not ACTIVE
 *   answers `not-active`.
 * - **Ending writes** are conditional on the claim token. A refused write answers `fenced`: another
 *   runner took over, and this one stops at once (BR6.6).
 * - **Claims** are taken only when free or expired. A family request's claim ignores
 *   `next_attempt_at`; the sweep's honours it with the due tolerance, skips the run's worked set and
 *   can ask for never-attempted sessions only (the reserved slots, NFR3.5, R-01, R-16).
 * - The **rate count** of a session that is gone answers `SESSION_INVALID` (R-05).
 * - No method logs a session ID, a value or a statement.
 */

/** A session's state; ENDED is not stored: it means no row exists. */
export type SessionState = "ACTIVE" | "ENDING";
/** Why a session ends (D-CD13). */
export type EndReason = "finished" | "idle" | "discarded";
/** The consented-record step of an ending (BR6.3). */
export type ConsentedRecordStep = "pending" | "stored" | "dropped" | "not-needed";
/** The adult declaration (CN-SP3). */
export type AdultDeclarationValue =
  "patient-agrees" | "patient-cannot-decide" | "patient-has-passed-away";

/** How far an ending has got (EndingProgress plus the attempt bookkeeping of R-08, R-15, R-16). */
export interface EndingRow {
  readonly reason: EndReason;
  readonly jobCancelled: boolean;
  readonly consentedRecordStep: ConsentedRecordStep;
  readonly consentedRecordAttempts: number;
  readonly consentedRecordAttemptAt?: Millis;
  readonly ownersConfirmed: readonly string[];
  readonly ownersAlerted: readonly string[];
  readonly cancelAlerted: boolean;
  readonly cancelAttempts: number;
  readonly endingSince: Millis;
  readonly lastAttemptAt?: Millis;
  readonly nextAttemptAt?: Millis;
}

/** One session (entities.md Session). */
export interface SessionRow {
  readonly sessionId: SessionId;
  readonly state: SessionState;
  readonly revision: number;
  readonly createdAt: Millis;
  readonly lastActivityAt: Millis;
  readonly idleWarningShownAt?: Millis;
  readonly answersLockedAt?: Millis;
  readonly discardRequestedAt?: Millis;
  readonly isProbe: boolean;
  readonly idleSkippedAt?: Millis;
  readonly claimToken: number;
  readonly claimUntil?: Millis;
  /** Present exactly while the session is ENDING. */
  readonly ending?: EndingRow;
}

/** The closed-beta answer (entities.md BetaConsent). */
export interface BetaRow {
  readonly answer: "agree" | "decline";
  /** Present exactly when the answer is agree. */
  readonly betaConsentId?: BetaConsentId;
  readonly betaTextVersion: string;
  readonly decidedAt: Millis;
}

/** What the family was shown and agreed to (entities.md ConsentRecord). */
export interface ConsentRow {
  readonly noticeVersion: string;
  readonly consentWordingVersion: string;
  readonly processingConsent: "given" | "declined";
  readonly noticeShownAt: Millis;
  readonly processingDecidedAt: Millis;
  readonly storageConsent: "unanswered" | "yes" | "no";
  readonly storageDecidedAt?: Millis;
  readonly beta?: BetaRow;
}

/** Whose bill this is and what was declared (entities.md PatientDeclaration). */
export interface DeclarationRow {
  readonly relationship: Relationship;
  readonly authorisedToShare: boolean;
  readonly patientIsMinor?: boolean;
  readonly guardianDeclared?: boolean;
  readonly adultDeclaration?: AdultDeclarationValue;
  readonly complete: boolean;
  readonly declaredAt: Millis;
}

/** One session with everything of it this unit holds. */
export interface SessionView {
  readonly session: SessionRow;
  readonly consent?: ConsentRow;
  readonly declaration?: DeclarationRow;
  /** Deletion attempts per owner in this ending. */
  readonly ownerAttempts: Readonly<Record<string, number>>;
}

/**
 * One family write. `lastActivityAt` is activity: it also clears `idleWarningShownAt` and
 * `idleSkippedAt` (W8). `consent` and `declaration` replace the stored record whole; the caller
 * merges what W4 keeps.
 */
export interface FamilyPatch {
  readonly lastActivityAt?: Millis;
  readonly idleWarningShownAt?: Millis;
  readonly answersLockedAt?: Millis;
  readonly consent?: ConsentRow;
  readonly declaration?: DeclarationRow;
}

/** What a family write answers. */
export type FamilyWriteAnswer = "written" | "conflict" | "not-active";

/** A runner's hold on an ending. */
export interface Claim {
  readonly sessionId: SessionId;
  readonly token: number;
}

/**
 * What the ENDING write answers. `activity-moved` answers an idle end (`ifLastActivityAt` given)
 * whose session is still ACTIVE but has had activity since the idle verdict was read: nothing is
 * written and the session stays open (BR5.2, BR5.5; code-generation review-01 R-01).
 */
export type MarkEndingAnswer =
  | { readonly kind: "marked"; readonly claim?: Claim }
  | { readonly kind: "already-ending" }
  | { readonly kind: "activity-moved" }
  | { readonly kind: "missing" };

/** What a family request's claim answers. */
export type RequestClaimAnswer =
  | { readonly kind: "claimed"; readonly claim: Claim }
  | { readonly kind: "held" }
  | { readonly kind: "not-ending" }
  | { readonly kind: "missing" };

/**
 * What the discard override answers (BR7.1, W12 step 3). `overridden` carries the
 * consented-record attempt time as the same write found it, so the caller decides whether a record
 * attempt may be in flight on the row it overrode, never on an earlier read (review-01 R-04).
 */
export type DiscardOverrideAnswer =
  | { readonly kind: "overridden"; readonly consentedRecordAttemptAt?: Millis }
  | "not-pending"
  | "active"
  | "missing";

/** What counting a consented-record attempt answers. */
export type RecordAttemptAnswer =
  { readonly attempts: number } | "discarded" | "exhausted" | "fenced";

/** A change to an ending, written under the claim. `null` clears `nextAttemptAt`. */
export interface EndingPatch {
  readonly reason?: EndReason;
  readonly jobCancelled?: boolean;
  readonly consentedRecordStep?: ConsentedRecordStep;
  readonly consentedRecordAttempts?: number;
  readonly consentedRecordAttemptAt?: Millis;
  readonly cancelAttempts?: number;
  readonly lastAttemptAt?: Millis;
  readonly nextAttemptAt?: Millis | null;
}

/** How an ending write treats the claim: renewed to `renewUntil`, or released. */
export interface ClaimRenewal {
  readonly renewUntil?: Millis;
  readonly release?: boolean;
}

/** An ACTIVE session idle long enough to be checked for its idle end (W10 step 1). */
export interface IdleCandidate {
  readonly sessionId: SessionId;
  readonly lastActivityAt: Millis;
  readonly idleSkippedAt?: Millis;
}

/** One minute of the call counter (observability-design section 2). */
export interface CallMinute {
  readonly minuteStart: Millis;
  readonly calls: number;
  readonly failed: number;
}

/** The gauges' session counts (BR11.1; observability-design section 2). */
export interface SessionCounts {
  /** ACTIVE sessions, probe sessions excluded. */
  readonly active: number;
  readonly ending: number;
  readonly endingOverHour: number;
  /** `endingSince` of the oldest ENDING session never attempted (`lastAttemptAt` unset), if any. */
  readonly oldestNeverAttemptedSince?: Millis;
}

/**
 * One ENDING session for the operator's `stuck-endings` listing (W14 step 4; BR6.8): its ID, how far
 * the ending got and the attempt counts. Printed to the operator's terminal only, never logged.
 */
export interface StuckEnding {
  readonly sessionId: SessionId;
  readonly ending: EndingRow;
  /** Deletion attempts per owner in this ending. */
  readonly ownerAttempts: Readonly<Record<string, number>>;
}

/** Per-call options: the request's or run's deadline, which caps the call (R-05). */
export interface StoreCall {
  readonly deadline?: Deadline;
}

/** The session store port. */
export interface SessionStore {
  /** Creates an ACTIVE session with `lastActivityAt` and `createdAt` at `now`. */
  createSession(
    input: { readonly sessionId: SessionId; readonly now: Millis; readonly isProbe: boolean },
    call?: StoreCall,
  ): Promise<Result<void>>;
  /** The session with its records, whatever its state; `undefined` when there is no row. */
  readSession(sessionId: SessionId, call?: StoreCall): Promise<Result<SessionView | undefined>>;
  /** One family write, conditional on ACTIVE and `revision`. */
  familyWrite(
    sessionId: SessionId,
    revision: number,
    patch: FamilyPatch,
    call?: StoreCall,
  ): Promise<Result<FamilyWriteAnswer>>;
  /** Sets `idleSkippedAt` alone: no revision, no activity (R-10). */
  markIdleSkipped(sessionId: SessionId, now: Millis, call?: StoreCall): Promise<Result<void>>;
  /**
   * ACTIVE sessions with `lastActivityAt` at or before `activeBefore`, never-skipped first, then by
   * `idleSkippedAt` and `lastActivityAt` (index `session_active_idle`, R-10), at most `limit`.
   */
  selectIdleDue(
    input: { readonly activeBefore: Millis; readonly limit: number },
    call?: StoreCall,
  ): Promise<Result<IdleCandidate[]>>;
  /**
   * The ENDING write (W11 step 1): only from ACTIVE. With `claimUntil` the writer takes the claim
   * (and counts as attempting); without it the session is left free for the sweep (R-13). With
   * `ifLastActivityAt` (the idle end) the write applies only while `lastActivityAt` is still that
   * value, the one the idle verdict was computed from; activity committed since answers
   * `activity-moved` and writes nothing (review-01 R-01).
   */
  markEnding(
    sessionId: SessionId,
    input: {
      readonly reason: EndReason;
      readonly now: Millis;
      readonly claimUntil?: Millis;
      readonly ifLastActivityAt?: Millis;
    },
    call?: StoreCall,
  ): Promise<Result<MarkEndingAnswer>>;
  /** A family request's claim: free or expired, whatever `nextAttemptAt` says (R-02, R-16). */
  claimForRequest(
    sessionId: SessionId,
    input: { readonly now: Millis; readonly until: Millis },
    call?: StoreCall,
  ): Promise<Result<RequestClaimAnswer>>;
  /**
   * One sweep slot's claim (reliability-design section 3): the next ENDING session that is free or
   * expired, not in `worked`, and due (`nextAttemptAt` at most `now + dueTolerance`), ordered never
   * attempted first, then by `lastAttemptAt` and `endingSince`. `neverAttemptedOnly` is the
   * reserved slots' choice. Sets `lastAttemptAt`. Taken once among racing runners (SKIP LOCKED).
   */
  claimNextForSweep(
    input: {
      readonly now: Millis;
      readonly until: Millis;
      readonly worked: readonly SessionId[];
      readonly dueTolerance: number;
      readonly neverAttemptedOnly: boolean;
    },
    call?: StoreCall,
  ): Promise<Result<Claim | undefined>>;
  /** One ending write under the claim; renews or releases the claim in the same write. */
  endingWrite(
    claim: Claim,
    patch: EndingPatch,
    renewal: ClaimRenewal,
    call?: StoreCall,
  ): Promise<Result<"written" | "fenced">>;
  /**
   * Counts one consented-record attempt before it is made (W11 step 3; BR6.3): in one claim-token
   * write that re-checks the reason and `discardRequestedAt`, raises `consentedRecordAttempts`
   * (refused at `maxAttempts`), sets `consentedRecordAttemptAt` and renews the claim. Answers
   * `discarded` when a discard arrived, `exhausted` when no attempt is left or the step is no
   * longer pending, `fenced` when the claim moved.
   */
  countRecordAttempt(
    claim: Claim,
    input: { readonly now: Millis; readonly renewUntil: Millis; readonly maxAttempts: number },
    call?: StoreCall,
  ): Promise<Result<RecordAttemptAnswer>>;
  /** Raises one owner's attempt count and renews the claim, before the attempt is made (BR6.4). */
  countOwnerAttempt(
    claim: Claim,
    owner: string,
    input: { readonly now: Millis; readonly renewUntil: Millis },
    call?: StoreCall,
  ): Promise<Result<{ readonly attempts: number } | "fenced">>;
  /** Adds `owner` to `ownersConfirmed` once, atomically and without the claim (R-02). */
  confirmOwner(
    sessionId: SessionId,
    owner: string,
    call?: StoreCall,
  ): Promise<Result<{ readonly ownersConfirmed: readonly string[] } | "missing">>;
  /** Records the owner's alert once per ending; true only for the call that recorded it (R-08). */
  flagOwnerAlerted(sessionId: SessionId, owner: string, call?: StoreCall): Promise<Result<boolean>>;
  /** Records the cancel alert once per ending; true only for the call that recorded it (R-08). */
  flagCancelAlerted(sessionId: SessionId, call?: StoreCall): Promise<Result<boolean>>;
  /**
   * The discard override on an ENDING session with the record step pending: reason `discarded`
   * and `discardRequestedAt`, whatever the claim (W12 step 3; R-02).
   */
  requestDiscard(
    sessionId: SessionId,
    now: Millis,
    call?: StoreCall,
  ): Promise<Result<DiscardOverrideAnswer>>;
  /** Deletes the session and every child in one statement, under the claim (W11 step 5). */
  deleteOwnEntries(claim: Claim, call?: StoreCall): Promise<Result<"deleted" | "fenced">>;
  /** Adds one to the session's count for the minute; `SESSION_INVALID` once the session is gone. */
  countRate(sessionId: SessionId, minuteStart: Millis, call?: StoreCall): Promise<Result<number>>;
  /** Adds one call, and one failed call when `failed` (the outcome hook). */
  addCall(minuteStart: Millis, failed: boolean, call?: StoreCall): Promise<Result<void>>;
  /** Adds one non-probe start. */
  addStart(minuteStart: Millis, call?: StoreCall): Promise<Result<void>>;
  /** Reads and deletes, in one transaction, every call minute before `before`. */
  takeCalls(before: Millis, call?: StoreCall): Promise<Result<CallMinute[]>>;
  /** The starts counted from `since`. */
  sumStarts(since: Millis, call?: StoreCall): Promise<Result<number>>;
  /** Deletes start minutes before `before`; answers how many. */
  removeStartsBefore(before: Millis, call?: StoreCall): Promise<Result<number>>;
  /** True, and records `now`, when `name` was last raised at least `minGapMs` ago or never. */
  alertDue(
    name: string,
    input: { readonly now: Millis; readonly minGapMs: number },
    call?: StoreCall,
  ): Promise<Result<boolean>>;
  /**
   * ACTIVE (probe sessions excluded), ENDING, ENDING since at or before `endingSince`, and the
   * oldest never-attempted ending (BR11.1, BR6.7; observability-design section 2).
   */
  countSessions(endingSince: Millis, call?: StoreCall): Promise<Result<SessionCounts>>;
  /**
   * The ENDING sessions with `endingSince` at or before `endingSince`, oldest first, at most `limit`
   * (index `session_ending_since`): the operator's `stuck-endings` listing (W14 step 4; BR6.8).
   */
  listStuckEndings(
    input: { readonly endingSince: Millis; readonly limit: number },
    call?: StoreCall,
  ): Promise<Result<StuckEnding[]>>;
}

/** A family write is decided again at most this many times after a conflict (NFR3.11). */
export const MAX_REDECIDES = 3;

/** What a decision answers: a write and the answer to give once it is written, or an answer now. */
export type FamilyDecision<T> =
  { readonly write: FamilyPatch; readonly then: T } | { readonly answer: Result<T> };

/**
 * Reads the session, decides, and writes conditionally; on a conflict reads and decides again, at
 * most {@link MAX_REDECIDES} times, then `STORE_UNAVAILABLE`. A missing or non-ACTIVE session is
 * given to `decide` as it is; a write that finds it no longer ACTIVE answers `SESSION_INVALID`.
 */
export async function writeWithRedecide<T>(
  store: SessionStore,
  sessionId: SessionId,
  decide: (view: SessionView | undefined) => FamilyDecision<T>,
  call?: StoreCall,
): Promise<Result<T>> {
  for (let attempt = 0; attempt < MAX_REDECIDES; attempt += 1) {
    const read = await store.readSession(sessionId, call);
    if (!read.ok) return read;
    const decision = decide(read.value);
    if ("answer" in decision) return decision.answer;
    const revision = read.value?.session.revision ?? 0;
    const written = await store.familyWrite(sessionId, revision, decision.write, call);
    if (!written.ok) return written;
    if (written.value === "written") return { ok: true, value: decision.then };
    if (written.value === "not-active") return fail("SESSION_INVALID", "session is not active");
  }
  return fail("STORE_UNAVAILABLE", "the session kept changing");
}

/** A test hook that makes an operation fail with the code it answers. */
export type StoreFault = (operation: string) => ErrorCode | undefined;

/** The start of the minute holding `at`, in UTC. */
export function minuteStartOf(at: Millis): Millis {
  return Math.floor(at / 60_000) * 60_000;
}

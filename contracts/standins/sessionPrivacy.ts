import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { ScheduledJob, SessionDataOwner } from "@/contracts/types/interfaces/c6";
import type {
  CaseProcessing,
  EndingAnswer,
  EndSessionInput,
  RecordBetaConsentInput,
  RecordConsentInput,
  RecordDeclarationInput,
  RecordStorageConsentInput,
  ResolvedSession,
  ResolveSessionInput,
  SessionGates,
  SessionPrivacy,
  StartedSession,
  StartSessionInput,
} from "@/contracts/types/interfaces/units";
import type { EndingProgress } from "@/contracts/types/shapes";
import type { Deadline } from "@/contracts/server/deadline";
import { fail, internal, notImplemented, ok, okVoid } from "@/contracts/server/errors/result";
import { newId, parseId } from "@/contracts/server/ids/newId";
import { raiseAlert } from "@/contracts/server/log/alerts";
import type { LogStep } from "@/contracts/server/log/events";
import { log, logFault } from "@/contracts/server/log/logger";
import { deletionList, type DeletionOwner } from "@/contracts/server/registry/sessionKeyed";
import { OWNER_DELETION_POLICY, type RetryPolicy } from "@/contracts/server/retry/policies";
import { withRetry } from "@/contracts/server/retry/withRetry";
import {
  EndSessionInput as EndSessionSchema,
  LockAnswersInput as LockAnswersSchema,
  RecordBetaConsentInput as RecordBetaConsentSchema,
  RecordConsentInput as RecordConsentSchema,
  RecordDeclarationInput as RecordDeclarationSchema,
  ResolveSessionInput as ResolveSessionSchema,
  StartSessionInput as StartSessionSchema,
} from "@/contracts/server/schemas/operations";
import { ids } from "@/contracts/server/schemas/primitives";
import { nowInstant, operation } from "@/contracts/standins/operation";
import { TEXT_VERSIONS } from "@/text/catalogue";

/** A session idle this long is ended by the sweep (D-CD13). */
export const IDLE_LIMIT_MS = 30 * 60 * 1000;

interface SessionRecord {
  readonly sessionId: SessionId;
  state: "ACTIVE" | "ENDING";
  lastActivityAt: number;
  gates: SessionGates;
  /** Set by `lockAnswers` before the first chunk; consent and declarations are then fixed (CN-SP6). */
  answersLocked: boolean;
  /** True only for a complete `patient-has-passed-away` declaration (BR3.7). */
  patientDeceased: boolean;
  /** Recorded after each step while ENDING, so an interrupted end resumes (BR5.10). */
  progress?: EndingProgress;
}

/** What the session-privacy stand-in is built with. */
export interface SessionPrivacyDeps {
  readonly caseProcessing: Pick<CaseProcessing, "cancel" | "isPreparing">;
  /** Every owner on the deletion list derived from the registry (BR5.2, BR5.8). */
  readonly owners: Readonly<Record<DeletionOwner, SessionDataOwner>>;
  /** The owner-deletion retry policy (BR5.6); tests may shorten it. */
  readonly ownerDeletionPolicy?: RetryPolicy;
}

/** How the stand-in reads a declaration: complete, incomplete, or a field of another path. */
type DeclarationVerdict = "complete" | "incomplete" | "wrong-path";

/**
 * The declarations a session needs (FR1.5 to FR1.7; BR3.1 to BR3.5; CN-SP3), as the stand-in
 * reads them. `self` takes no other field; anyone else answers whether the patient is under 18;
 * a minor needs the guardian declaration and an adult exactly one `adultDeclaration`. A field
 * that belongs to another path is refused. The full rules are session-privacy's model (Step 7).
 */
function readDeclaration(d: RecordDeclarationInput): DeclarationVerdict {
  if (d.relationship === "self") {
    const extra =
      d.patientIsMinor !== undefined ||
      d.guardianDeclared !== undefined ||
      d.adultDeclaration !== undefined;
    if (extra) return "wrong-path";
    return d.authorisedToShare ? "complete" : "incomplete";
  }
  if (d.patientIsMinor === true && d.adultDeclaration !== undefined) return "wrong-path";
  if (d.patientIsMinor === false && d.guardianDeclared !== undefined) return "wrong-path";
  if (d.patientIsMinor === undefined && (d.guardianDeclared ?? d.adultDeclaration) !== undefined) {
    return "wrong-path";
  }
  if (!d.authorisedToShare || d.patientIsMinor === undefined) return "incomplete";
  if (d.patientIsMinor) return d.guardianDeclared === true ? "complete" : "incomplete";
  return d.adultDeclaration !== undefined ? "complete" : "incomplete";
}

function deletionStep(owner: DeletionOwner): LogStep {
  return `delete-${owner}`;
}

/**
 * The session-privacy stand-in (C7; functional-spec.md sections 3 and 7). Sessions end
 * through one `endSession`, which cancels the job, takes the owners from the registry,
 * asks each to delete under the owner-deletion retry policy, and records its progress
 * after each step; a session stays ENDING until every owner has confirmed, and the idle
 * sweep resumes it without repeating a step (BR5.2, BR5.6, BR5.7, BR5.10).
 */
export class SessionPrivacyStandIn implements SessionPrivacy {
  private readonly sessions = new Map<string, SessionRecord>();
  private readonly ending = new Map<string, Promise<void>>();

  readonly idleSweep: ScheduledJob = Object.freeze({
    name: "session-idle-sweep",
    schedule: "every minute",
    intervalSeconds: 60,
    run: () => this.sweep(),
  });

  constructor(private readonly deps: SessionPrivacyDeps) {}

  startSession(input?: StartSessionInput, deadline?: Deadline): Promise<Result<StartedSession>> {
    void deadline; // in-memory: every call answers at once
    return operation(StartSessionSchema, input, async (i): Promise<Result<StartedSession>> => {
      const existing = i?.cookieValue ? this.activeRecord(i.cookieValue) : undefined;
      let previousDeleted: boolean | undefined;
      if (existing && i?.replaceExisting === true) {
        const ended = await this.endSession({ sessionId: existing.sessionId, reason: "discarded" });
        previousDeleted = ended.ok && ended.value.deletionConfirmed;
      } else if (existing) {
        return ok({ sessionId: existing.sessionId, isNew: false });
      }
      const sessionId = newId("SessionId");
      this.sessions.set(sessionId, {
        sessionId,
        state: "ACTIVE",
        lastActivityAt: Date.now(),
        gates: {
          noticeShown: false,
          processingConsent: false,
          declarationsComplete: false,
          // The closed beta is off in the skeleton, so there is nothing to answer (CN-SP7).
          betaAnswered: true,
        },
        answersLocked: false,
        patientDeceased: false,
      });
      log("session.started");
      return ok(
        previousDeleted === undefined
          ? { sessionId, isNew: true }
          : { sessionId, isNew: true, previousDeleted },
      );
    });
  }

  resolveSession(
    input: ResolveSessionInput,
    deadline?: Deadline,
  ): Promise<Result<ResolvedSession>> {
    void deadline; // in-memory: every call answers at once
    return operation(ResolveSessionSchema, input, async (i) => {
      // `purpose` answers an ENDING session too (CN-SP15); the stand-in deletes a session
      // within its own endSession call, so a resolve after it finds nothing either way.
      const record =
        i.purpose === undefined ? this.activeRecord(i.cookieValue) : this.anyRecord(i.cookieValue);
      if (!record) return fail("SESSION_INVALID", "session missing or ended");
      return ok({
        sessionId: record.sessionId,
        gates: { ...record.gates },
        answersLocked: record.answersLocked,
        patientDeceased: record.patientDeceased,
      });
    });
  }

  recordConsent(input: RecordConsentInput): Promise<Result<void>> {
    return operation(RecordConsentSchema, input, async (i) => {
      const record = this.activeRecord(i.sessionId);
      if (!record) return fail("SESSION_INVALID", "session missing or ended");
      if (record.answersLocked) return fail("ANSWERS_LOCKED", "answers are locked");
      const versionsKnown =
        i.noticeVersion === TEXT_VERSIONS.notice &&
        i.consentWordingVersion === TEXT_VERSIONS.consentWording;
      if (!versionsKnown) return fail("VALIDATION_FAILED", "unknown text version");
      if (!i.noticeShown) return fail("VALIDATION_FAILED", "notice not shown");
      record.gates = {
        ...record.gates,
        noticeShown: i.noticeShown,
        processingConsent: i.processingConsent,
      };
      return okVoid();
    });
  }

  recordDeclaration(input: RecordDeclarationInput): Promise<Result<void>> {
    return operation(RecordDeclarationSchema, input, async (i) => {
      const record = this.activeRecord(i.sessionId);
      if (!record) return fail("SESSION_INVALID", "session missing or ended");
      if (record.answersLocked) return fail("ANSWERS_LOCKED", "answers are locked");
      const verdict = readDeclaration(i);
      if (verdict === "wrong-path") {
        return fail("VALIDATION_FAILED", "a field of another declaration path");
      }
      const complete = verdict === "complete";
      record.gates = { ...record.gates, declarationsComplete: complete };
      record.patientDeceased = complete && i.adultDeclaration === "patient-has-passed-away";
      return complete
        ? okVoid()
        : fail("DECLARATION_INCOMPLETE", "a required declaration is missing");
    });
  }

  recordBetaConsent(input: RecordBetaConsentInput): Promise<Result<void>> {
    return operation(RecordBetaConsentSchema, input, async (i) => {
      const record = this.activeRecord(i.sessionId);
      if (!record) return fail("SESSION_INVALID", "session missing or ended");
      // The closed-beta switch is off in the skeleton, so every beta answer is refused (CN-SP7).
      return fail("VALIDATION_FAILED", "closed beta is off");
    });
  }

  lockAnswers(sessionId: SessionId): Promise<Result<void>> {
    return operation(LockAnswersSchema, sessionId, async (sid) => {
      const record = this.activeRecord(sid);
      if (!record) return fail("SESSION_INVALID", "session missing or ended");
      const g = record.gates;
      const passed =
        g.noticeShown && g.processingConsent && g.declarationsComplete && g.betaAnswered;
      if (!passed) return fail("GATE_NOT_PASSED", "a gate is not passed");
      record.answersLocked = true;
      return okVoid();
    });
  }

  async recordStorageConsent(input: RecordStorageConsentInput): Promise<Result<void>> {
    void input;
    return notImplemented();
  }

  touchActivity(sessionId: SessionId, deadline?: Deadline): Promise<Result<void>> {
    void deadline; // in-memory: every call answers at once
    return operation(ids.SessionId, sessionId, async (sid) => {
      const record = this.activeRecord(sid);
      if (!record) return fail("SESSION_INVALID", "session missing or ended");
      record.lastActivityAt = Date.now();
      return okVoid();
    });
  }

  async idleStatus(
    sessionId: SessionId,
  ): Promise<Result<{ idleSeconds: number; warn: boolean; paused: boolean }>> {
    void sessionId;
    return notImplemented();
  }

  endSession(input: EndSessionInput): Promise<Result<{ ending: true } & EndingAnswer>> {
    return operation(EndSessionSchema, input, async (i) => {
      const record = this.sessions.get(i.sessionId);
      if (!record) return fail("SESSION_INVALID", "session missing or ended");
      if (record.state === "ACTIVE") {
        // From here resolveSession answers SESSION_INVALID for this cookie (step 1).
        record.state = "ENDING";
        record.progress = {
          reason: i.reason,
          jobCancelled: false,
          consentedRecordStep: "pending",
          ownersConfirmed: [],
          endingSince: nowInstant(),
        };
        log("session.ending");
      }
      await this.continueEnding(i.sessionId);
      return ok({ ending: true as const, deletionConfirmed: !this.sessions.has(i.sessionId) });
    });
  }

  discardEverything(
    sessionId: SessionId,
  ): Promise<Result<{ deletionStarted: true } & EndingAnswer>> {
    return operation(ids.SessionId, sessionId, async (sid) => {
      const ended = await this.endSession({ sessionId: sid, reason: "discarded" });
      return ended.ok
        ? ok({ deletionStarted: true as const, deletionConfirmed: ended.value.deletionConfirmed })
        : ended;
    });
  }

  /** The session's state: ACTIVE, ENDING, or ENDED when no record of it remains (tests). */
  sessionState(sessionId: SessionId): "ACTIVE" | "ENDING" | "ENDED" {
    return this.sessions.get(sessionId)?.state ?? "ENDED";
  }

  /** The session's recorded ending progress (tests). */
  endingProgress(sessionId: SessionId): EndingProgress | undefined {
    const progress = this.sessions.get(sessionId)?.progress;
    return progress ? { ...progress, ownersConfirmed: [...progress.ownersConfirmed] } : undefined;
  }

  private activeRecord(cookieValue: string): SessionRecord | undefined {
    const record = this.anyRecord(cookieValue);
    return record?.state === "ACTIVE" ? record : undefined;
  }

  private anyRecord(cookieValue: string): SessionRecord | undefined {
    const parsed = parseId("SessionId", cookieValue);
    return parsed.ok ? this.sessions.get(parsed.value) : undefined;
  }

  /** One continuation per session at a time; a second caller waits for the same one. */
  private continueEnding(sessionId: SessionId): Promise<void> {
    const inProgress = this.ending.get(sessionId);
    if (inProgress) return inProgress;
    const run = this.runEnding(sessionId).finally(() => this.ending.delete(sessionId));
    this.ending.set(sessionId, run);
    return run;
  }

  /** Continues an ENDING session from its recorded progress, never repeating a step (BR5.10). */
  private async runEnding(sessionId: SessionId): Promise<void> {
    const record = this.sessions.get(sessionId);
    const progress = record?.progress;
    if (!record || !progress) return;
    if (!progress.jobCancelled) {
      const cancelled = await this.deps.caseProcessing.cancel(sessionId);
      if (!cancelled.ok) {
        raiseAlert("alert.job-cancel-failed", { step: "cancel-job", code: cancelled.error.code });
        return;
      }
      progress.jobCancelled = true;
    }
    if (progress.consentedRecordStep === "pending") {
      // Storage consent is never recorded in the skeleton (functional-spec.md section 7).
      progress.consentedRecordStep = "not-needed";
    }
    const owners = deletionList();
    const pending = owners.filter((owner) => !progress.ownersConfirmed.includes(owner));
    await Promise.all(pending.map((owner) => this.deleteThrough(owner, sessionId, progress)));
    if (owners.every((owner) => progress.ownersConfirmed.includes(owner))) {
      this.sessions.delete(sessionId); // own entries last: Session, ConsentRecord, PatientDeclaration
      log("session.ended", { step: "delete-own-entries" });
    }
  }

  private async deleteThrough(
    owner: DeletionOwner,
    sessionId: SessionId,
    progress: EndingProgress,
  ) {
    const deleted = await withRetry(this.deps.ownerDeletionPolicy ?? OWNER_DELETION_POLICY, () =>
      this.deps.owners[owner].deleteSessionData(sessionId),
    );
    if (deleted.ok) {
      progress.ownersConfirmed.push(owner);
      return;
    }
    raiseAlert("alert.owner-delete-failed", {
      step: deletionStep(owner),
      code: deleted.error.code,
    });
  }

  /**
   * The idle sweep's run (BR5.10, BR6.3): ends every ACTIVE session idle 30 minutes or more
   * that is not preparing a report, and resumes every ENDING session from its progress.
   * It selects everything due now, so a skipped run is caught up.
   */
  private async sweep(): Promise<Result<{ processed: number }>> {
    try {
      let processed = 0;
      const now = Date.now();
      for (const record of [...this.sessions.values()]) {
        if (record.state === "ENDING") {
          await this.continueEnding(record.sessionId);
          processed += 1;
        } else if (now - record.lastActivityAt >= IDLE_LIMIT_MS) {
          const preparing = await this.deps.caseProcessing.isPreparing(record.sessionId);
          if (preparing.ok && preparing.value) continue;
          await this.endSession({ sessionId: record.sessionId, reason: "idle" });
          processed += 1;
        }
      }
      return ok({ processed });
    } catch (error) {
      logFault("unit.fault", error, { step: "session-idle-sweep" });
      return internal();
    }
  }
}

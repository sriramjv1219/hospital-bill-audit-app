import "@/units/session-privacy/boundary";
import type { Result } from "@/contracts/types/errors";
import type { BetaConsentId, SessionId } from "@/contracts/types/ids";
import type { Relationship } from "@/contracts/types/shapes";
import { fail } from "@/contracts/server/errors/result";
import { sqlStateOf, type PgPoolLike } from "@/contracts/server/store/pgTransaction";
import type { Millis } from "@/units/session-privacy/boundary";
import type { SessionPool } from "@/units/session-privacy/store/pg/pool";
import {
  sessionTransaction,
  type PgTx,
  type RepeatKind,
} from "@/units/session-privacy/store/pg/transaction";
import type {
  AdultDeclarationValue,
  CallMinute,
  Claim,
  ClaimRenewal,
  ConsentedRecordStep,
  ConsentRow,
  DeclarationRow,
  DiscardOverrideAnswer,
  EndingPatch,
  EndingRow,
  EndReason,
  FamilyPatch,
  FamilyWriteAnswer,
  IdleCandidate,
  MarkEndingAnswer,
  RecordAttemptAnswer,
  RequestClaimAnswer,
  SessionCounts,
  SessionRow,
  SessionStore,
  SessionView,
  StoreCall,
  StuckEnding,
} from "@/units/session-privacy/store/store";

/*
 * The PostgreSQL session store (code-generation Step 11; security-design sections 1 and 2;
 * reliability-design sections 2 to 4 and 9; infrastructure-specification corrections R-16; R-05,
 * R-17 of the NFR Design). The same port and the same decisions as the in-memory store:
 *
 * - every call is one explicit transaction under the caller's deadline (the contracts wrapper);
 * - family writes are `WHERE state = 'ACTIVE' AND revision = $n` and raise the revision; ending
 *   writes are `WHERE state = 'ENDING' AND ending_claim_token = $n` (fencing, BR6.6);
 * - the sweep's claim takes one row with `FOR UPDATE SKIP LOCKED`, so racing runners never take the
 *   same session, and the family's claim takes only a free or expired claim (R-02);
 * - the rate count's foreign key to `session` (ON DELETE CASCADE) makes an increment racing a
 *   deletion either removed with it or refused with 23503, answered SESSION_INVALID (R-05);
 * - instants are bound parameters (`$n::timestamptz`) and durations are `make_interval(secs => $n)`;
 *   no value is ever written into a statement's text, and every statement is unnamed (R-17).
 *
 * The app and the worker build it on their own role's pool. No statement text, parameter or row is
 * ever logged or put in an error reason.
 */

const T = "session_privacy";
const at = (ms: Millis) => new Date(ms).toISOString();
const atOrNull = (ms: Millis | undefined) => (ms === undefined ? null : at(ms));

const SESSION_COLUMNS = `s.session_id, s.state, s.revision, s.created_at, s.last_activity_at,
  s.idle_warning_shown_at, s.answers_locked_at, s.discard_requested_at, s.is_probe, s.idle_skipped_at,
  s.ending_reason, s.job_cancelled, s.consented_record_step, s.consented_record_attempts,
  s.consented_record_attempt_at, s.owners_confirmed, s.owners_alerted, s.cancel_alerted,
  s.cancel_attempts, s.ending_since, s.last_attempt_at, s.next_attempt_at, s.ending_claim_token,
  s.ending_claim_until`;

const CONSENT_COLUMNS = `c.session_id AS c_session_id, c.notice_version, c.consent_wording_version,
  c.processing_consent, c.notice_shown_at, c.processing_decided_at, c.storage_consent,
  c.storage_decided_at, c.beta_answer, c.beta_consent_id, c.beta_text_version, c.beta_decided_at`;

const DECLARATION_COLUMNS = `d.session_id AS d_session_id, d.relationship, d.authorised_to_share,
  d.patient_is_minor, d.guardian_declared, d.adult_declaration, d.complete, d.declared_at`;

type Row = Record<string, unknown>;

const num = (v: unknown) => v as number;
const opt = <T>(v: unknown): T | undefined =>
  v === null || v === undefined ? undefined : (v as T);

/** `base` plus every field of `extra` that is defined, so an absent value stays absent. */
function withOptional<T>(base: Partial<T>, extra: Record<string, unknown>): T {
  const out: Record<string, unknown> = { ...(base as Record<string, unknown>) };
  for (const [key, value] of Object.entries(extra)) if (value !== undefined) out[key] = value;
  return out as T;
}

function sessionFrom(r: Row): SessionRow {
  const ending: EndingRow | undefined =
    r.state === "ENDING"
      ? withOptional(
          {
            reason: r.ending_reason as EndReason,
            jobCancelled: r.job_cancelled as boolean,
            consentedRecordStep: r.consented_record_step as ConsentedRecordStep,
            consentedRecordAttempts: num(r.consented_record_attempts),
            ownersConfirmed: r.owners_confirmed as string[],
            ownersAlerted: r.owners_alerted as string[],
            cancelAlerted: r.cancel_alerted as boolean,
            cancelAttempts: num(r.cancel_attempts),
            endingSince: num(r.ending_since),
          },
          {
            consentedRecordAttemptAt: opt(r.consented_record_attempt_at),
            lastAttemptAt: opt(r.last_attempt_at),
            nextAttemptAt: opt(r.next_attempt_at),
          },
        )
      : undefined;
  return withOptional(
    {
      sessionId: r.session_id as SessionId,
      state: r.state as SessionRow["state"],
      revision: num(r.revision),
      createdAt: num(r.created_at),
      lastActivityAt: num(r.last_activity_at),
      isProbe: r.is_probe as boolean,
      claimToken: num(r.ending_claim_token),
    },
    {
      idleWarningShownAt: opt(r.idle_warning_shown_at),
      answersLockedAt: opt(r.answers_locked_at),
      discardRequestedAt: opt(r.discard_requested_at),
      idleSkippedAt: opt(r.idle_skipped_at),
      claimUntil: opt(r.ending_claim_until),
      ending,
    },
  );
}

function consentFrom(r: Row): ConsentRow | undefined {
  if (r.c_session_id === null || r.c_session_id === undefined) return undefined;
  const beta =
    r.beta_answer === null
      ? undefined
      : withOptional(
          {
            answer: r.beta_answer as "agree" | "decline",
            betaTextVersion: r.beta_text_version as string,
            decidedAt: num(r.beta_decided_at),
          },
          { betaConsentId: opt<BetaConsentId>(r.beta_consent_id) },
        );
  return withOptional(
    {
      noticeVersion: r.notice_version as string,
      consentWordingVersion: r.consent_wording_version as string,
      processingConsent: r.processing_consent as ConsentRow["processingConsent"],
      noticeShownAt: num(r.notice_shown_at),
      processingDecidedAt: num(r.processing_decided_at),
      storageConsent: r.storage_consent as ConsentRow["storageConsent"],
    },
    { storageDecidedAt: opt(r.storage_decided_at), beta },
  );
}

function declarationFrom(r: Row): DeclarationRow | undefined {
  if (r.d_session_id === null || r.d_session_id === undefined) return undefined;
  return withOptional(
    {
      relationship: r.relationship as Relationship,
      authorisedToShare: r.authorised_to_share as boolean,
      complete: r.complete as boolean,
      declaredAt: num(r.declared_at),
    },
    {
      patientIsMinor: opt<boolean>(r.patient_is_minor),
      guardianDeclared: opt<boolean>(r.guardian_declared),
      adultDeclaration: opt<AdultDeclarationValue>(r.adult_declaration),
    },
  );
}

/** What the PostgreSQL store is built with. */
export interface PgSessionStoreOptions {
  /** The process's own role pool (`session_privacy_app` or `session_privacy_worker`). */
  readonly pool: SessionPool | { readonly role: SessionPool["role"]; readonly pool: PgPoolLike };
  /** The wait before a store retry; a real timer by default (tests inject one). */
  readonly sleep?: (ms: number) => Promise<void>;
}

/** A unique violation (an ID already in use) or a foreign-key violation (the session is gone). */
const FK_VIOLATION = "23503";
const UNIQUE_VIOLATION = "23505";

/** The session store on PostgreSQL. */
export class PgSessionStore implements SessionStore {
  private readonly pool: PgPoolLike;
  private readonly sleep: ((ms: number) => Promise<void>) | undefined;

  constructor(options: PgSessionStoreOptions) {
    this.pool = options.pool.pool as PgPoolLike;
    this.sleep = options.sleep;
  }

  createSession(
    input: { sessionId: SessionId; now: Millis; isProbe: boolean },
    call?: StoreCall,
  ): Promise<Result<void>> {
    return this.tx(
      call,
      "once",
      async (tx) => {
        await tx.query(
          `INSERT INTO ${T}.session (session_id, created_at, last_activity_at, is_probe)
           VALUES ($1, $2::timestamptz, $2::timestamptz, $3)`,
          [input.sessionId, at(input.now), input.isProbe],
        );
      },
      (error) =>
        sqlStateOf(error) === UNIQUE_VIOLATION
          ? fail("INTERNAL", "session ID already in use")
          : undefined,
    );
  }

  readSession(sessionId: SessionId, call?: StoreCall): Promise<Result<SessionView | undefined>> {
    return this.tx(call, "repeat-safe", async (tx) => this.read(tx, sessionId));
  }

  familyWrite(
    sessionId: SessionId,
    revision: number,
    patch: FamilyPatch,
    call?: StoreCall,
  ): Promise<Result<FamilyWriteAnswer>> {
    return this.tx(call, "once", async (tx): Promise<FamilyWriteAnswer> => {
      const sets = ["revision = revision + 1"];
      const values: unknown[] = [sessionId, revision];
      const bind = (value: unknown) => {
        values.push(value);
        return `$${values.length}`;
      };
      if (patch.lastActivityAt !== undefined) {
        sets.push(`last_activity_at = ${bind(at(patch.lastActivityAt))}::timestamptz`);
        sets.push("idle_warning_shown_at = NULL", "idle_skipped_at = NULL");
      }
      if (patch.idleWarningShownAt !== undefined) {
        sets.push(`idle_warning_shown_at = ${bind(at(patch.idleWarningShownAt))}::timestamptz`);
      }
      if (patch.answersLockedAt !== undefined) {
        sets.push(
          `answers_locked_at = COALESCE(answers_locked_at, ${bind(at(patch.answersLockedAt))}::timestamptz)`,
        );
      }
      const updated = await tx.query(
        `UPDATE ${T}.session SET ${sets.join(", ")}
         WHERE session_id = $1 AND state = 'ACTIVE' AND revision = $2 RETURNING 1`,
        values,
      );
      if (updated.length === 0) {
        const found = await tx.query<{ state: string }>(
          `SELECT state FROM ${T}.session WHERE session_id = $1`,
          [sessionId],
        );
        return found[0]?.state === "ACTIVE" ? "conflict" : "not-active";
      }
      if (patch.consent) await this.writeConsent(tx, sessionId, patch.consent);
      if (patch.declaration) await this.writeDeclaration(tx, sessionId, patch.declaration);
      return "written";
    });
  }

  markIdleSkipped(sessionId: SessionId, now: Millis, call?: StoreCall): Promise<Result<void>> {
    return this.tx(call, "repeat-safe", async (tx) => {
      await tx.query(
        `UPDATE ${T}.session SET idle_skipped_at = $2::timestamptz
         WHERE session_id = $1 AND state = 'ACTIVE'`,
        [sessionId, at(now)],
      );
    });
  }

  selectIdleDue(
    input: { activeBefore: Millis; limit: number },
    call?: StoreCall,
  ): Promise<Result<IdleCandidate[]>> {
    return this.tx(call, "repeat-safe", async (tx) => {
      const rows = await tx.query(
        `SELECT session_id, last_activity_at, idle_skipped_at FROM ${T}.session
         WHERE state = 'ACTIVE' AND last_activity_at <= $1::timestamptz
         ORDER BY idle_skipped_at NULLS FIRST, last_activity_at
         LIMIT $2`,
        [at(input.activeBefore), input.limit],
      );
      return rows.map((r) =>
        withOptional(
          { sessionId: r.session_id as SessionId, lastActivityAt: num(r.last_activity_at) },
          { idleSkippedAt: opt(r.idle_skipped_at) },
        ),
      );
    });
  }

  markEnding(
    sessionId: SessionId,
    input: { reason: EndReason; now: Millis; claimUntil?: Millis; ifLastActivityAt?: Millis },
    call?: StoreCall,
  ): Promise<Result<MarkEndingAnswer>> {
    return this.tx(call, "once", async (tx): Promise<MarkEndingAnswer> => {
      const claimed = input.claimUntil !== undefined;
      const guarded = input.ifLastActivityAt !== undefined;
      const rows = await tx.query(
        `UPDATE ${T}.session SET
           state = 'ENDING', revision = revision + 1,
           ending_reason = $2, ending_since = $3::timestamptz,
           job_cancelled = false, consented_record_step = 'pending',
           consented_record_attempts = 0, consented_record_attempt_at = NULL,
           owners_confirmed = '{}', owners_alerted = '{}', cancel_alerted = false,
           cancel_attempts = 0, next_attempt_at = NULL,
           last_attempt_at = CASE WHEN $4 THEN $3::timestamptz ELSE NULL END,
           ending_claim_token = ending_claim_token + CASE WHEN $4 THEN 1 ELSE 0 END,
           ending_claim_until = $5::timestamptz
         WHERE session_id = $1 AND state = 'ACTIVE'
           AND ($6::timestamptz IS NULL OR last_activity_at = $6::timestamptz)
         RETURNING ending_claim_token`,
        [
          sessionId,
          input.reason,
          at(input.now),
          claimed,
          atOrNull(input.claimUntil),
          atOrNull(input.ifLastActivityAt),
        ],
      );
      if (rows.length === 1) {
        if (!claimed) return { kind: "marked" };
        return { kind: "marked", claim: { sessionId, token: num(rows[0]!.ending_claim_token) } };
      }
      const found = await tx.query<{ state: string }>(
        `SELECT state FROM ${T}.session WHERE session_id = $1`,
        [sessionId],
      );
      if (found.length === 0) return { kind: "missing" };
      // ACTIVE with the guard given: activity moved since the idle verdict (review-01 R-01).
      return found[0]!.state === "ACTIVE" && guarded
        ? { kind: "activity-moved" }
        : { kind: "already-ending" };
    });
  }

  claimForRequest(
    sessionId: SessionId,
    input: { now: Millis; until: Millis },
    call?: StoreCall,
  ): Promise<Result<RequestClaimAnswer>> {
    return this.tx(call, "once", async (tx): Promise<RequestClaimAnswer> => {
      const rows = await tx.query(
        `UPDATE ${T}.session SET ending_claim_token = ending_claim_token + 1,
           ending_claim_until = $3::timestamptz, last_attempt_at = $2::timestamptz
         WHERE session_id = $1 AND state = 'ENDING'
           AND (ending_claim_until IS NULL OR ending_claim_until < $2::timestamptz)
         RETURNING ending_claim_token`,
        [sessionId, at(input.now), at(input.until)],
      );
      if (rows.length === 1) {
        return { kind: "claimed", claim: { sessionId, token: num(rows[0]!.ending_claim_token) } };
      }
      const found = await tx.query<{ state: string }>(
        `SELECT state FROM ${T}.session WHERE session_id = $1`,
        [sessionId],
      );
      if (found.length === 0) return { kind: "missing" };
      return found[0]!.state === "ENDING" ? { kind: "held" } : { kind: "not-ending" };
    });
  }

  claimNextForSweep(
    input: {
      now: Millis;
      until: Millis;
      worked: readonly SessionId[];
      dueTolerance: number;
      neverAttemptedOnly: boolean;
    },
    call?: StoreCall,
  ): Promise<Result<Claim | undefined>> {
    return this.tx(call, "once", async (tx) => {
      const rows = await tx.query(
        `UPDATE ${T}.session s
         SET ending_claim_token = s.ending_claim_token + 1,
             ending_claim_until = $2::timestamptz, last_attempt_at = $1::timestamptz
         WHERE s.session_id = (
           SELECT session_id FROM ${T}.session
           WHERE state = 'ENDING'
             AND (ending_claim_until IS NULL OR ending_claim_until < $1::timestamptz)
             AND (next_attempt_at IS NULL
                  OR next_attempt_at <= $1::timestamptz + make_interval(secs => $4::double precision))
             AND NOT (session_id = ANY ($3::text[]))
             AND (NOT $5 OR last_attempt_at IS NULL)
           ORDER BY last_attempt_at NULLS FIRST, ending_since
           LIMIT 1 FOR UPDATE SKIP LOCKED)
         RETURNING s.session_id, s.ending_claim_token`,
        [
          at(input.now),
          at(input.until),
          [...input.worked],
          input.dueTolerance / 1000,
          input.neverAttemptedOnly,
        ],
      );
      const row = rows[0];
      return row
        ? { sessionId: row.session_id as SessionId, token: num(row.ending_claim_token) }
        : undefined;
    });
  }

  endingWrite(
    claim: Claim,
    patch: EndingPatch,
    renewal: ClaimRenewal,
    call?: StoreCall,
  ): Promise<Result<"written" | "fenced">> {
    return this.tx(call, "repeat-safe", async (tx): Promise<"written" | "fenced"> => {
      const sets: string[] = [];
      const values: unknown[] = [claim.sessionId, claim.token];
      const bind = (value: unknown) => {
        values.push(value);
        return `$${values.length}`;
      };
      if (patch.reason !== undefined) sets.push(`ending_reason = ${bind(patch.reason)}`);
      if (patch.jobCancelled !== undefined)
        sets.push(`job_cancelled = ${bind(patch.jobCancelled)}`);
      if (patch.consentedRecordStep !== undefined) {
        sets.push(`consented_record_step = ${bind(patch.consentedRecordStep)}`);
      }
      if (patch.consentedRecordAttempts !== undefined) {
        sets.push(`consented_record_attempts = ${bind(patch.consentedRecordAttempts)}`);
      }
      if (patch.consentedRecordAttemptAt !== undefined) {
        sets.push(
          `consented_record_attempt_at = ${bind(at(patch.consentedRecordAttemptAt))}::timestamptz`,
        );
      }
      if (patch.cancelAttempts !== undefined)
        sets.push(`cancel_attempts = ${bind(patch.cancelAttempts)}`);
      if (patch.lastAttemptAt !== undefined) {
        sets.push(`last_attempt_at = ${bind(at(patch.lastAttemptAt))}::timestamptz`);
      }
      if (patch.nextAttemptAt !== undefined) {
        sets.push(
          `next_attempt_at = ${bind(atOrNull(patch.nextAttemptAt ?? undefined))}::timestamptz`,
        );
      }
      if (renewal.release) sets.push("ending_claim_until = NULL");
      else if (renewal.renewUntil !== undefined) {
        sets.push(`ending_claim_until = ${bind(at(renewal.renewUntil))}::timestamptz`);
      }
      // A write with nothing to change still proves the claim is held.
      if (sets.length === 0) sets.push("ending_claim_token = ending_claim_token");
      const rows = await tx.query(
        `UPDATE ${T}.session SET ${sets.join(", ")}
         WHERE session_id = $1 AND state = 'ENDING' AND ending_claim_token = $2 RETURNING 1`,
        values,
      );
      return rows.length === 1 ? "written" : "fenced";
    });
  }

  countRecordAttempt(
    claim: Claim,
    input: { now: Millis; renewUntil: Millis; maxAttempts: number },
    call?: StoreCall,
  ): Promise<Result<RecordAttemptAnswer>> {
    return this.tx(call, "once", async (tx): Promise<RecordAttemptAnswer> => {
      const rows = await tx.query(
        `UPDATE ${T}.session SET consented_record_attempts = consented_record_attempts + 1,
           consented_record_attempt_at = $3::timestamptz, last_attempt_at = $3::timestamptz,
           ending_claim_until = $4::timestamptz
         WHERE session_id = $1 AND state = 'ENDING' AND ending_claim_token = $2
           AND ending_reason <> 'discarded' AND discard_requested_at IS NULL
           AND consented_record_step = 'pending' AND consented_record_attempts < $5
         RETURNING consented_record_attempts`,
        [claim.sessionId, claim.token, at(input.now), at(input.renewUntil), input.maxAttempts],
      );
      if (rows[0]) return { attempts: num(rows[0].consented_record_attempts) };
      const found = await tx.query<{ held: boolean; discarded: boolean }>(
        `SELECT (state = 'ENDING' AND ending_claim_token = $2) AS held,
           (ending_reason = 'discarded' OR discard_requested_at IS NOT NULL) AS discarded
         FROM ${T}.session WHERE session_id = $1`,
        [claim.sessionId, claim.token],
      );
      const row = found[0];
      if (!row || !row.held) return "fenced";
      return row.discarded ? "discarded" : "exhausted";
    });
  }

  countOwnerAttempt(
    claim: Claim,
    owner: string,
    input: { now: Millis; renewUntil: Millis },
    call?: StoreCall,
  ): Promise<Result<{ attempts: number } | "fenced">> {
    return this.tx(call, "once", async (tx): Promise<{ attempts: number } | "fenced"> => {
      const held = await tx.query(
        `UPDATE ${T}.session SET last_attempt_at = $3::timestamptz, ending_claim_until = $4::timestamptz
         WHERE session_id = $1 AND state = 'ENDING' AND ending_claim_token = $2 RETURNING 1`,
        [claim.sessionId, claim.token, at(input.now), at(input.renewUntil)],
      );
      if (held.length === 0) return "fenced";
      const rows = await tx.query(
        `INSERT INTO ${T}.owner_attempt (session_id, owner, attempts) VALUES ($1, $2, 1)
         ON CONFLICT (session_id, owner) DO UPDATE SET attempts = owner_attempt.attempts + 1
         RETURNING attempts`,
        [claim.sessionId, owner],
      );
      return { attempts: num(rows[0]!.attempts) };
    });
  }

  confirmOwner(
    sessionId: SessionId,
    owner: string,
    call?: StoreCall,
  ): Promise<Result<{ ownersConfirmed: readonly string[] } | "missing">> {
    return this.tx(
      call,
      "repeat-safe",
      async (tx): Promise<{ ownersConfirmed: readonly string[] } | "missing"> => {
        const rows = await tx.query(
          `UPDATE ${T}.session SET owners_confirmed = CASE
             WHEN $2 = ANY (owners_confirmed) THEN owners_confirmed
             ELSE array_append(owners_confirmed, $2) END
         WHERE session_id = $1 AND state = 'ENDING'
         RETURNING owners_confirmed`,
          [sessionId, owner],
        );
        return rows[0] ? { ownersConfirmed: rows[0].owners_confirmed as string[] } : "missing";
      },
    );
  }

  flagOwnerAlerted(
    sessionId: SessionId,
    owner: string,
    call?: StoreCall,
  ): Promise<Result<boolean>> {
    return this.tx(call, "once", async (tx) => {
      const rows = await tx.query(
        `UPDATE ${T}.session SET owners_alerted = array_append(owners_alerted, $2)
         WHERE session_id = $1 AND state = 'ENDING' AND NOT ($2 = ANY (owners_alerted))
         RETURNING 1`,
        [sessionId, owner],
      );
      return rows.length === 1;
    });
  }

  flagCancelAlerted(sessionId: SessionId, call?: StoreCall): Promise<Result<boolean>> {
    return this.tx(call, "once", async (tx) => {
      const rows = await tx.query(
        `UPDATE ${T}.session SET cancel_alerted = true
         WHERE session_id = $1 AND state = 'ENDING' AND NOT cancel_alerted RETURNING 1`,
        [sessionId],
      );
      return rows.length === 1;
    });
  }

  requestDiscard(
    sessionId: SessionId,
    now: Millis,
    call?: StoreCall,
  ): Promise<Result<DiscardOverrideAnswer>> {
    return this.tx(call, "repeat-safe", async (tx): Promise<DiscardOverrideAnswer> => {
      const rows = await tx.query(
        `UPDATE ${T}.session SET ending_reason = 'discarded',
           discard_requested_at = COALESCE(discard_requested_at, $2::timestamptz)
         WHERE session_id = $1 AND state = 'ENDING' AND consented_record_step = 'pending'
         RETURNING consented_record_attempt_at`,
        [sessionId, at(now)],
      );
      // The attempt time as this same write found the row (review-01 R-04).
      if (rows.length === 1) {
        const attemptAt = opt<Millis>(rows[0]!.consented_record_attempt_at);
        return attemptAt === undefined
          ? { kind: "overridden" }
          : { kind: "overridden", consentedRecordAttemptAt: attemptAt };
      }
      const found = await tx.query<{ state: string }>(
        `SELECT state FROM ${T}.session WHERE session_id = $1`,
        [sessionId],
      );
      if (found.length === 0) return "missing";
      return found[0]!.state === "ACTIVE" ? "active" : "not-pending";
    });
  }

  deleteOwnEntries(claim: Claim, call?: StoreCall): Promise<Result<"deleted" | "fenced">> {
    return this.tx(call, "once", async (tx): Promise<"deleted" | "fenced"> => {
      const rows = await tx.query(
        `DELETE FROM ${T}.session
         WHERE session_id = $1 AND state = 'ENDING' AND ending_claim_token = $2 RETURNING 1`,
        [claim.sessionId, claim.token],
      );
      return rows.length === 1 ? "deleted" : "fenced";
    });
  }

  countRate(sessionId: SessionId, minuteStart: Millis, call?: StoreCall): Promise<Result<number>> {
    return this.tx(
      call,
      "once",
      async (tx) => {
        const rows = await tx.query(
          `INSERT INTO ${T}.session_rate_count (session_id, minute_start, count)
           VALUES ($1, $2::timestamptz, 1)
           ON CONFLICT (session_id, minute_start)
           DO UPDATE SET count = session_rate_count.count + 1
           RETURNING count`,
          [sessionId, at(minuteStart)],
        );
        return num(rows[0]!.count);
      },
      (error) =>
        sqlStateOf(error) === FK_VIOLATION ? fail("SESSION_INVALID", "session missing") : undefined,
    );
  }

  addCall(minuteStart: Millis, failed: boolean, call?: StoreCall): Promise<Result<void>> {
    return this.tx(call, "once", async (tx) => {
      await tx.query(
        `INSERT INTO ${T}.session_call_count (minute_start, calls, failed)
         VALUES ($1::timestamptz, 1, $2)
         ON CONFLICT (minute_start) DO UPDATE SET calls = session_call_count.calls + 1,
           failed = session_call_count.failed + EXCLUDED.failed`,
        [at(minuteStart), failed ? 1 : 0],
      );
    });
  }

  addStart(minuteStart: Millis, call?: StoreCall): Promise<Result<void>> {
    return this.tx(call, "once", async (tx) => {
      await tx.query(
        `INSERT INTO ${T}.session_start_count (minute_start, count) VALUES ($1::timestamptz, 1)
         ON CONFLICT (minute_start) DO UPDATE SET count = session_start_count.count + 1`,
        [at(minuteStart)],
      );
    });
  }

  takeCalls(before: Millis, call?: StoreCall): Promise<Result<CallMinute[]>> {
    return this.tx(call, "once", async (tx) => {
      const rows = await tx.query(
        `DELETE FROM ${T}.session_call_count WHERE minute_start < $1::timestamptz
         RETURNING minute_start, calls, failed`,
        [at(before)],
      );
      return rows
        .map((r) => ({
          minuteStart: num(r.minute_start),
          calls: num(r.calls),
          failed: num(r.failed),
        }))
        .sort((a, b) => a.minuteStart - b.minuteStart);
    });
  }

  sumStarts(since: Millis, call?: StoreCall): Promise<Result<number>> {
    return this.tx(call, "repeat-safe", async (tx) => {
      const rows = await tx.query(
        `SELECT COALESCE(sum(count), 0)::integer AS total FROM ${T}.session_start_count
         WHERE minute_start >= $1::timestamptz`,
        [at(since)],
      );
      return num(rows[0]!.total);
    });
  }

  removeStartsBefore(before: Millis, call?: StoreCall): Promise<Result<number>> {
    return this.tx(call, "once", async (tx) => {
      const rows = await tx.query(
        `WITH removed AS (DELETE FROM ${T}.session_start_count
           WHERE minute_start < $1::timestamptz RETURNING 1)
         SELECT count(*)::integer AS n FROM removed`,
        [at(before)],
      );
      return num(rows[0]!.n);
    });
  }

  alertDue(
    name: string,
    input: { now: Millis; minGapMs: number },
    call?: StoreCall,
  ): Promise<Result<boolean>> {
    return this.tx(call, "once", async (tx) => {
      const rows = await tx.query(
        `INSERT INTO ${T}.alert_state (alert_name, last_raised_at) VALUES ($1, $2::timestamptz)
         ON CONFLICT (alert_name) DO UPDATE SET last_raised_at = EXCLUDED.last_raised_at
         WHERE alert_state.last_raised_at
               <= $2::timestamptz - make_interval(secs => $3::double precision)
         RETURNING 1`,
        [name, at(input.now), input.minGapMs / 1000],
      );
      return rows.length === 1;
    });
  }

  countSessions(endingSince: Millis, call?: StoreCall): Promise<Result<SessionCounts>> {
    return this.tx(call, "repeat-safe", async (tx) => {
      const rows = await tx.query(
        `SELECT count(*) FILTER (WHERE state = 'ACTIVE' AND NOT is_probe)::integer AS active,
                count(*) FILTER (WHERE state = 'ENDING')::integer AS ending,
                count(*) FILTER (WHERE state = 'ENDING' AND ending_since <= $1::timestamptz)::integer
                  AS over,
                min(ending_since) FILTER (WHERE state = 'ENDING' AND last_attempt_at IS NULL)
                  AS oldest_never_attempted
         FROM ${T}.session`,
        [at(endingSince)],
      );
      const r = rows[0]!;
      const counts = { active: num(r.active), ending: num(r.ending), endingOverHour: num(r.over) };
      return r.oldest_never_attempted === null || r.oldest_never_attempted === undefined
        ? counts
        : { ...counts, oldestNeverAttemptedSince: num(r.oldest_never_attempted) };
    });
  }

  listStuckEndings(
    input: { endingSince: Millis; limit: number },
    call?: StoreCall,
  ): Promise<Result<StuckEnding[]>> {
    return this.tx(call, "repeat-safe", async (tx) => {
      const rows = await tx.query(
        `SELECT ${SESSION_COLUMNS},
           COALESCE((SELECT jsonb_object_agg(a.owner, a.attempts) FROM ${T}.owner_attempt a
                     WHERE a.session_id = s.session_id), '{}'::jsonb) AS owner_attempts
         FROM ${T}.session s
         WHERE s.state = 'ENDING' AND s.ending_since <= $1::timestamptz
         ORDER BY s.ending_since
         LIMIT $2`,
        [at(input.endingSince), input.limit],
      );
      return rows.map((r) => ({
        sessionId: r.session_id as SessionId,
        ending: sessionFrom(r).ending!,
        ownerAttempts: r.owner_attempts as Record<string, number>,
      }));
    });
  }

  // ---------- internals ----------

  /**
   * One store call: a retried deadline transaction under `STORE_POLICY` (NFR3.2; review-01 R-03).
   * `repeat` says whether the operation may be repeated after a lost `COMMIT` answer
   * (store/pg/transaction.ts).
   */
  private tx<T>(
    call: StoreCall | undefined,
    repeat: RepeatKind,
    work: (tx: PgTx) => Promise<T>,
    mapError?: (error: unknown) => Result<never> | undefined,
  ): Promise<Result<T>> {
    return sessionTransaction(this.pool, call, repeat, work, mapError, this.sleep);
  }

  private async read(tx: PgTx, sessionId: SessionId): Promise<SessionView | undefined> {
    const rows = await tx.query(
      `SELECT ${SESSION_COLUMNS}, ${CONSENT_COLUMNS}, ${DECLARATION_COLUMNS},
         COALESCE((SELECT jsonb_object_agg(a.owner, a.attempts) FROM ${T}.owner_attempt a
                   WHERE a.session_id = s.session_id), '{}'::jsonb) AS owner_attempts
       FROM ${T}.session s
       LEFT JOIN ${T}.consent_record c ON c.session_id = s.session_id
       LEFT JOIN ${T}.patient_declaration d ON d.session_id = s.session_id
       WHERE s.session_id = $1`,
      [sessionId],
    );
    const row = rows[0];
    if (!row) return undefined;
    return withOptional(
      { session: sessionFrom(row), ownerAttempts: row.owner_attempts as Record<string, number> },
      { consent: consentFrom(row), declaration: declarationFrom(row) },
    );
  }

  private async writeConsent(tx: PgTx, sessionId: SessionId, c: ConsentRow): Promise<void> {
    await tx.query(
      `INSERT INTO ${T}.consent_record (session_id, notice_version, consent_wording_version,
         processing_consent, notice_shown_at, processing_decided_at, storage_consent,
         storage_decided_at, beta_answer, beta_consent_id, beta_text_version, beta_decided_at)
       VALUES ($1, $2, $3, $4, $5::timestamptz, $6::timestamptz, $7, $8::timestamptz, $9, $10, $11,
         $12::timestamptz)
       ON CONFLICT (session_id) DO UPDATE SET
         notice_version = EXCLUDED.notice_version,
         consent_wording_version = EXCLUDED.consent_wording_version,
         processing_consent = EXCLUDED.processing_consent,
         notice_shown_at = EXCLUDED.notice_shown_at,
         processing_decided_at = EXCLUDED.processing_decided_at,
         storage_consent = EXCLUDED.storage_consent,
         storage_decided_at = EXCLUDED.storage_decided_at,
         beta_answer = EXCLUDED.beta_answer,
         beta_consent_id = EXCLUDED.beta_consent_id,
         beta_text_version = EXCLUDED.beta_text_version,
         beta_decided_at = EXCLUDED.beta_decided_at`,
      [
        sessionId,
        c.noticeVersion,
        c.consentWordingVersion,
        c.processingConsent,
        at(c.noticeShownAt),
        at(c.processingDecidedAt),
        c.storageConsent,
        atOrNull(c.storageDecidedAt),
        c.beta?.answer ?? null,
        c.beta?.betaConsentId ?? null,
        c.beta?.betaTextVersion ?? null,
        atOrNull(c.beta?.decidedAt),
      ],
    );
  }

  private async writeDeclaration(tx: PgTx, sessionId: SessionId, d: DeclarationRow): Promise<void> {
    await tx.query(
      `INSERT INTO ${T}.patient_declaration (session_id, relationship, authorised_to_share,
         patient_is_minor, guardian_declared, adult_declaration, complete, declared_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::timestamptz)
       ON CONFLICT (session_id) DO UPDATE SET
         relationship = EXCLUDED.relationship,
         authorised_to_share = EXCLUDED.authorised_to_share,
         patient_is_minor = EXCLUDED.patient_is_minor,
         guardian_declared = EXCLUDED.guardian_declared,
         adult_declaration = EXCLUDED.adult_declaration,
         complete = EXCLUDED.complete,
         declared_at = EXCLUDED.declared_at`,
      [
        sessionId,
        d.relationship,
        d.authorisedToShare,
        d.patientIsMinor ?? null,
        d.guardianDeclared ?? null,
        d.adultDeclaration ?? null,
        d.complete,
        at(d.declaredAt),
      ],
    );
  }
}

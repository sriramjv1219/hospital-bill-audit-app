/**
 * The shared interfaces C6 and C3 fix (entities.md "Interfaces"), plus `SessionLiveness` and
 * `BetaConsentLookup` added by document-intake change note CN-DI4.
 *
 * Client-safe: type declarations only (NFR7.6).
 */
import type { z } from "zod";
import type { Result } from "@/contracts/types/errors";
import type { BetaConsentId, SessionId } from "@/contracts/types/ids";
import type { PageReading } from "@/contracts/types/shapes";
import type * as Ops from "@/contracts/server/schemas/operations";

/**
 * Implemented by every unit that holds session data, so session-privacy can delete a
 * session's data through its owner (ADR-002; BR5.4, BR5.5, BR5.9).
 */
export interface SessionDataOwner {
  /** Idempotent; deletes every registry entity with its children; refuses later writes. */
  deleteSessionData(sessionId: SessionId): Promise<Result<{ deleted: true }>>;
  /** Exactly the registry entries this owner owns (BR5.3). Not a Result: C6 fixes a plain list. */
  listSessionKeyedEntities(): readonly string[];
}

/**
 * A job the worker runs on a fixed interval (D-CD9; CN-1). `intervalSeconds` (60 to
 * 86,400) decides when it runs; `schedule` is a human-readable label only (BR6.1).
 */
export interface ScheduledJob {
  readonly name: string;
  readonly schedule: string;
  readonly intervalSeconds: number;
  /**
   * Processes everything due at run time, not only what arrived since the last run (BR6.3). The
   * runner fires `signal` when its scheduled-job run lock was lost (case-processing TS-4,
   * reliability-design section 6) and when the worker is stopping (its drain; session-privacy
   * NFR3.13): the job then starts no new work and returns. A job that does not watch it simply
   * finishes its run, which is safe because every scheduled job may be repeated.
   */
  run(signal?: AbortSignal): Promise<Result<{ processed: number }>>;
}

/** Input of `BetaHandoverSink.acceptBetaOriginal`, derived from its schema (NFR7.1; BR7.1). */
export type AcceptBetaOriginalInput = z.output<typeof Ops.AcceptBetaOriginalInput>;

/** Where document-intake hands a closed-beta original before deleting its copy (D-CD10; BR7). */
export interface BetaHandoverSink {
  /**
   * Answers the new bill and the generated 10-character reference code the contributor is shown
   * once, to ask for withdrawal later (BR3.3; change note CN-41, additive).
   */
  acceptBetaOriginal(input: AcceptBetaOriginalInput): Promise<Result<AcceptBetaOriginalAnswer>>;
}

/** What `acceptBetaOriginal` answers, derived from its schema (CN-41). */
export type AcceptBetaOriginalAnswer = z.output<typeof Ops.AcceptBetaOriginalAnswer>;

/** Input of `BillReaderAdapter.readPage` (C3), derived from its schema (NFR7.1; BR9.1). */
export type ReadPageAdapterInput = z.output<typeof Ops.ReadPageAdapterInput>;

/**
 * The only path for bill content to leave the system (C3, ADR-005). Never logs page
 * content (BR9.1); returns values as printed (BR9.3); only approved services may be
 * wired behind it (BR9.4).
 */
export interface BillReaderAdapter {
  /** The adapter's name, checked against the build profile's allow-list (NFR19.1). */
  readonly name: string;
  readonly schemaVersion: 1;
  /** Errors: READ_TIMEOUT, READ_REJECTED, SERVICE_UNAVAILABLE, INTERNAL. */
  readPage(input: ReadPageAdapterInput): Promise<Result<PageReading>>;
}

/** What `SessionLiveness.isLive` answers (document-intake change note CN-DI4). */
export type SessionLivenessAnswer = "live" | "ended" | "unavailable";

/**
 * Whether a session is still live, for document-intake's sweep (CN-DI4; document-intake
 * BR9.2). Implemented by session-privacy. `ended` only when the session store was read and
 * holds no live session with that ID; any error, time-out or missing wiring is `unavailable`,
 * so a session is never treated as ended by mistake.
 */
export interface SessionLiveness {
  isLive(sessionId: SessionId): Promise<Result<SessionLivenessAnswer>>;
}

/**
 * The session's closed-beta consent, if any, for document-intake's hand-over (CN-DI4;
 * document-intake BR8.5). Implemented by session-privacy; `null` when there is none.
 */
export interface BetaConsentLookup {
  betaConsentFor(sessionId: SessionId): Promise<Result<BetaConsentId | null>>;
}

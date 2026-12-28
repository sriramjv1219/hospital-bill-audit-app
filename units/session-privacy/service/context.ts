// What the C7 operations run with (code-generation Step 20), and the small helpers they share: the
// operation boundary (strict input, a thrown fault becomes INTERNAL, a failure is logged by its code
// only), a call to another unit capped by its own limit, and the reading of a session's gates.
// Every other unit arrives through its contracts interface, injected by the container (NFR7.2).
import "@/units/session-privacy/boundary";
import type { z } from "zod";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { SessionDataOwner } from "@/contracts/types/interfaces/c6";
import type {
  CaseProcessing,
  FeedbackInsights,
  SessionGates,
} from "@/contracts/types/interfaces/units";
import { Deadline } from "@/contracts/server/deadline";
import { internal } from "@/contracts/server/errors/result";
import { log, logFault } from "@/contracts/server/log/logger";
import type { DeletionOwner } from "@/contracts/server/registry/sessionKeyed";
import { parseInput } from "@/contracts/server/schemas/parse";
import type { AfterOptions } from "@/contracts/server/routes/afterResponse";
import type { SessionClock, Sleep } from "@/units/session-privacy/boundary";
import { gatesFrom } from "@/units/session-privacy/model/gates";
import type { SessionPrivacySettings } from "@/units/session-privacy/settings";
import type { SessionStore, SessionView, StoreCall } from "@/units/session-privacy/store/store";

/** The texts whose version IDs a family's answers record (CN-SP4, CN-SP7; BR2.1, BR9.2). */
export type TextKind = "notice" | "consentWording" | "beta";

/**
 * The text catalogue's lookup of version IDs, injected by the composition point: this unit never
 * imports the catalogue (its import rule), and it records only the IDs, never a sentence (NFR13.1).
 */
export type TextVersionCheck = (kind: TextKind, versionId: string) => boolean;

/** The other units' operations this unit calls (functional-spec section 2). */
export interface SessionPrivacyPeers {
  readonly caseProcessing: Pick<CaseProcessing, "preparationStatus" | "progress" | "cancel">;
  readonly feedbackInsights: Pick<FeedbackInsights, "storeConsentedRecord" | "deleteSessionData">;
  /** Every owner on the registry's deletion list (BR6.4; contracts BR5.2). */
  readonly owners: Readonly<Record<DeletionOwner, SessionDataOwner>>;
}

/** Everything an operation reads. */
export interface ServiceContext {
  readonly store: SessionStore;
  readonly settings: SessionPrivacySettings;
  readonly clock: SessionClock;
  readonly sleep: Sleep;
  /** The closed-beta switch (fixed off outside `test`, AC9.5.3). */
  readonly betaEnabled: boolean;
  readonly isKnownText: TextVersionCheck;
  readonly peers: SessionPrivacyPeers;
  /** How work after the answer is handed to the host (R-02); tests inject the mode. */
  readonly after?: AfterOptions;
}

/**
 * The boundary of every C7 operation (BR1.5): the input is checked by its strict schema
 * (VALIDATION_FAILED on any mismatch), the body runs, and an unexpected fault becomes INTERNAL,
 * logged without its message. A named failure is logged by its code only, never its reason or a
 * value.
 */
export async function guarded<S extends z.ZodType, T>(
  schema: S,
  raw: unknown,
  body: (input: z.output<S>) => Promise<Result<T>>,
): Promise<Result<T>> {
  const input = parseInput(schema, raw);
  if (!input.ok) return input;
  try {
    const result = await body(input.value);
    if (!result.ok && result.error.code !== "SESSION_INVALID") {
      log("unit.failure", { code: result.error.code });
    }
    return result;
  } catch (error) {
    logFault("unit.fault", error);
    return internal();
  }
}

/** The store call options for a deadline. */
export function storeCall(deadline: Deadline | undefined): StoreCall {
  return deadline ? { deadline } : {};
}

/**
 * Calls another unit's operation, capped at `limitMs` (and at the deadline's time left when one is
 * given); a call still running at the cap answers `code`. The call itself is not stopped.
 */
export function capped<T>(
  limitMs: number,
  work: () => Promise<Result<T>>,
  deadline?: Deadline,
  code: "STORE_UNAVAILABLE" | "TIMED_OUT" | "SERVICE_UNAVAILABLE" = "TIMED_OUT",
): Promise<Result<T>> {
  const ms = Math.max(0, Math.min(limitMs, deadline ? deadline.msLeft() : limitMs));
  let started: Promise<Result<T>>;
  try {
    started = work();
  } catch {
    started = Promise.resolve(internal());
  }
  return Deadline.after(Math.floor(ms)).race(started, code);
}

/** The session's gates from what the store holds (W6; BR4.1, BR9.1, BR9.2; CN-SP2). */
export function gatesOf(view: SessionView, betaEnabled: boolean): SessionGates {
  return gatesFrom({
    ...(view.consent
      ? {
          consent: {
            processingConsent: view.consent.processingConsent,
            betaAnswered: view.consent.beta !== undefined,
          },
        }
      : {}),
    ...(view.declaration ? { declarationComplete: view.declaration.complete } : {}),
    betaEnabled,
  });
}

/** True when `view` is an ACTIVE session. */
export function isActive(view: SessionView | undefined): view is SessionView {
  return view?.session.state === "ACTIVE";
}

/** The session ID when `text` is one; any malformed value is treated as unknown (BR1.2). */
export type MaybeSession = SessionId | undefined;

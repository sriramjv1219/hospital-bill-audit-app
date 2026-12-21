// LC-10, the closed-beta hand-over client (code-generation Step 56; W10 step 2, W14, W15 step 1;
// BR5.5, BR8.4, BR8.5, BR8.6; NFR8.7; reliability-design section 8; security-design section 14).
// In the closed beta only, a read original from a session with beta consent, not protected, is
// sent to test-set-quality through `BetaHandoverSink.acceptBetaOriginal` before it is deleted:
// 30 s a try and up to 3 retries (1, 2 and 4 s apart, the contract's BETA_HANDOVER_POLICY), the
// deletion mark read before every try, and the call given up at once when this process's session
// deletion cancels it through its abort signal. A failed or abandoned hand-over raises
// `alert.beta-handover-failed`; the original is deleted whatever happened. The production profile
// refuses the beta on (config.ts) and a sink wired (`checkLaunchBeta`).
import "@/units/document-intake/boundary";
import type { ErrorCode, Result } from "@/contracts/types/errors";
import type { BetaConsentId, SessionId } from "@/contracts/types/ids";
import type { BetaConsentLookup, BetaHandoverSink } from "@/contracts/types/interfaces/c6";
import { fail, ok } from "@/contracts/server/errors/result";
import { raiseAlert } from "@/contracts/server/log/alerts";
import { log } from "@/contracts/server/log/logger";
import { BETA_HANDOVER_POLICY } from "@/contracts/server/retry/policies";
import type { BuildProfile } from "@/contracts/server/config/runtimeConfig";
import type { IntakeClock, Sleep } from "@/units/document-intake/boundary";
import type { ByteStore } from "@/units/document-intake/files/byteStore";
import { originalKey } from "@/units/document-intake/files/keys";
import { MAX_FILE_BYTES } from "@/units/document-intake/model/limits";
import type { IntakeFile } from "@/units/document-intake/model/records";
import type { IntakeStore } from "@/units/document-intake/store/store";

/** The beta as a process is wired with it (BR8.5, BR8.6). Off unless every part is given. */
export interface BetaWiring {
  readonly enabled: boolean;
  readonly sink?: BetaHandoverSink;
  readonly consent?: BetaConsentLookup;
}

/** The beta when nothing is wired: off. */
export const BETA_OFF: BetaWiring = Object.freeze({ enabled: false });

/** How a hand-over ended. */
export type HandoverOutcome =
  | { readonly kind: "none" }
  | { readonly kind: "handed"; readonly referenceCode: string }
  | { readonly kind: "failed" }
  | { readonly kind: "abandoned" };

/** The hand-over outcomes a log line names (`document_intake_beta_handover_total`). */
export const HANDOVER_OUTCOMES = ["handed", "failed", "abandoned"] as const;

/** One try's limit, the retries and the waits between tries (contract table, BETA_HANDOVER_POLICY). */
export const HANDOVER_TRY_MS = BETA_HANDOVER_POLICY.attemptTimeoutMs;
export const HANDOVER_RETRIES = BETA_HANDOVER_POLICY.retries;
export const HANDOVER_BACKOFF_MS = BETA_HANDOVER_POLICY.backoffMs;

/**
 * The hand-overs under way in this process, by session, so a session deletion here cancels them
 * through their abort signal and never waits for them (BR8.4, reliability-design section 8).
 */
export class HandoversUnderWay {
  private readonly bySession = new Map<SessionId, Set<AbortController>>();

  start(sessionId: SessionId): AbortController {
    const controller = new AbortController();
    let set = this.bySession.get(sessionId);
    if (!set) {
      set = new Set();
      this.bySession.set(sessionId, set);
    }
    set.add(controller);
    return controller;
  }

  finish(sessionId: SessionId, controller: AbortController): void {
    const set = this.bySession.get(sessionId);
    set?.delete(controller);
    if (set && set.size === 0) this.bySession.delete(sessionId);
  }

  /** Aborts every hand-over of the session; answers how many were under way. */
  cancel(sessionId: SessionId): number {
    const set = this.bySession.get(sessionId);
    if (!set) return 0;
    for (const controller of set) controller.abort();
    this.bySession.delete(sessionId);
    return set.size;
  }

  /** Hand-overs under way (tests). */
  get size(): number {
    let n = 0;
    for (const set of this.bySession.values()) n += set.size;
    return n;
  }
}

/** What a hand-over reads and writes. */
export interface HandoverDeps {
  readonly store: IntakeStore;
  readonly bytes: ByteStore;
  readonly clock: IntakeClock;
  readonly sleep: Sleep;
  readonly beta: BetaWiring;
  readonly handovers: HandoversUnderWay;
}

/** The session's beta consent when the beta applies at all; `undefined` when it does not. */
async function consentFor(
  beta: BetaWiring,
  sessionId: SessionId,
): Promise<Result<BetaConsentId | undefined>> {
  if (!beta.enabled || !beta.sink || !beta.consent) return ok(undefined);
  try {
    const looked = await beta.consent.betaConsentFor(sessionId);
    if (!looked.ok) return looked;
    return ok(looked.value ?? undefined);
  } catch {
    return fail("STORE_UNAVAILABLE", "beta consent not reachable");
  }
}

/**
 * True when the original is kept after the cut for a hand-over at release (BR3.8, BR8.5): the beta
 * is on, the session has beta consent, and the file is not protected (BR5.5). Any doubt deletes it.
 */
export async function keepsOriginal(
  beta: BetaWiring,
  file: Pick<IntakeFile, "sessionId" | "passwordProtected">,
): Promise<boolean> {
  if (file.passwordProtected) return false;
  const consent = await consentFor(beta, file.sessionId);
  return consent.ok && consent.value !== undefined;
}

const outcomeLine = (outcome: (typeof HANDOVER_OUTCOMES)[number]) =>
  log("document-intake.beta-handover", { intakeOutcome: outcome, step: "beta-handover" });

function failed(kind: "failed" | "abandoned", code?: ErrorCode): HandoverOutcome {
  outcomeLine(kind);
  raiseAlert("alert.beta-handover-failed", { step: "beta-handover", ...(code ? { code } : {}) });
  return { kind };
}

/** True once the session's deletion has started (read before every try). */
async function deletionStarted(deps: HandoverDeps, sessionId: SessionId): Promise<boolean> {
  const read = await deps.store.read(sessionId, async (r) => {
    const checklist = await r.checklist();
    return ok(checklist?.deletionStartedAt !== undefined);
  });
  // A store that cannot be read is no reason to keep trying: the original is deleted next.
  return !read.ok || read.value;
}

type TryAnswer =
  | { readonly kind: "answer"; readonly result: Result<{ referenceCode: string }> }
  | { readonly kind: "timeout" }
  | { readonly kind: "aborted" };

/**
 * One try, bounded by 30 s and by the abort signal. The 30 s wait gets its own signal, aborted as
 * soon as the race settles, so its timer is cleared once the sink answers or the deletion cancels
 * the try, and never keeps the process alive after the try has ended.
 */
async function oneTry(
  deps: HandoverDeps,
  sink: BetaHandoverSink,
  input: { file: Uint8Array; documentType: string; betaConsentId: BetaConsentId },
  signal: AbortSignal,
): Promise<TryAnswer> {
  if (signal.aborted) return { kind: "aborted" };
  let onAbort!: () => void;
  const aborted = new Promise<TryAnswer>((resolve) => {
    onAbort = () => resolve({ kind: "aborted" });
    signal.addEventListener("abort", onAbort, { once: true });
  });
  const tryEnded = new AbortController();
  try {
    return await Promise.race<TryAnswer>([
      sink
        .acceptBetaOriginal(input)
        .then((result): TryAnswer => ({ kind: "answer", result }))
        .catch((): TryAnswer => ({
          kind: "answer",
          result: fail("INTERNAL", "the beta sink failed"),
        })),
      deps.sleep(HANDOVER_TRY_MS, tryEnded.signal).then((): TryAnswer => ({ kind: "timeout" })),
      aborted,
    ]);
  } finally {
    tryEnded.abort();
    signal.removeEventListener("abort", onAbort);
  }
}

/**
 * W10 step 2 (BR8.5): hands the original over when the beta applies. Answers `none` when it does
 * not, the reference code when the sink took it, or `failed` / `abandoned` with the alert raised.
 */
export async function handOver(deps: HandoverDeps, file: IntakeFile): Promise<HandoverOutcome> {
  if (file.passwordProtected) return { kind: "none" };
  const consent = await consentFor(deps.beta, file.sessionId);
  if (!consent.ok) return failed("failed", consent.error.code);
  if (consent.value === undefined || !deps.beta.sink) return { kind: "none" };
  const sink = deps.beta.sink;
  const controller = deps.handovers.start(file.sessionId);
  try {
    const original = await deps.bytes.getBytes(
      originalKey(file.sessionId, file.fileId),
      MAX_FILE_BYTES,
    );
    if (!original.ok) return failed("failed", original.error.code);
    if (!original.value.found) return failed("failed");
    const input = {
      file: original.value.value,
      documentType: file.documentType,
      betaConsentId: consent.value,
    };
    let lastCode: ErrorCode | undefined;
    for (let attempt = 0; attempt <= HANDOVER_RETRIES; attempt += 1) {
      if (attempt > 0) await deps.sleep(HANDOVER_BACKOFF_MS[attempt - 1]);
      if (controller.signal.aborted || (await deletionStarted(deps, file.sessionId))) {
        return failed("abandoned", "CANCELLED");
      }
      const answer = await oneTry(deps, sink, input, controller.signal);
      if (answer.kind === "aborted") return failed("abandoned", "CANCELLED");
      if (answer.kind === "timeout") {
        lastCode = "STORE_UNAVAILABLE";
        continue;
      }
      if (answer.result.ok) {
        outcomeLine("handed");
        return { kind: "handed", referenceCode: answer.result.value.referenceCode };
      }
      lastCode = answer.result.error.code;
      if (!BETA_HANDOVER_POLICY.retryOn.includes(answer.result.error.code)) break;
    }
    return failed("failed", lastCode);
  } finally {
    deps.handovers.finish(file.sessionId, controller);
  }
}

/**
 * The launch-configuration check (BR8.6, NFR8.7; contracts BR7.3): in the launch profile the beta
 * is off and no sink and no consent lookup is wired, so every release path deletes.
 */
export function checkLaunchBeta(profile: BuildProfile, beta: BetaWiring): Result<void> {
  if (profile !== "launch") return ok(undefined);
  if (beta.enabled)
    return fail("VALIDATION_FAILED", "the closed beta is refused in the launch profile");
  if (beta.sink || beta.consent) {
    return fail(
      "VALIDATION_FAILED",
      "no beta sink or consent lookup may be wired in the launch profile",
    );
  }
  return ok(undefined);
}

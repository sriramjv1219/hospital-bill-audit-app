// W14 the closed-beta reference codes, and the probe session mark (code-generation Steps 51 and
// 56; BR8.5; NFR3.3; infrastructure-design review R-06). A code is kept on its file from the
// hand-over until family-ui confirms it showed it, so a lost answer loses nothing; only a released
// file's code is answered, once its original is gone for good. Codes are never logged.
import "@/units/document-intake/boundary";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type {
  BetaReferenceCodes,
  ConfirmBetaReferenceCodesShownInput,
} from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import type { IntakeDeps } from "@/units/document-intake/uploads/context";

const SESSION_ENDING = () => fail("SESSION_INVALID", "the session's deletion has started");

/** W14: the codes not yet confirmed as shown, oldest file first; empty outside the beta. */
export async function betaReferenceCodes(
  deps: IntakeDeps,
  sessionId: SessionId,
): Promise<Result<BetaReferenceCodes>> {
  return deps.store.read(sessionId, async (r) => {
    const checklist = await r.checklist();
    if (checklist?.deletionStartedAt !== undefined) return SESSION_ENDING();
    const referenceCodes = (await r.files())
      .filter((f) => f.uploadState === "released" && f.betaReferenceCode !== undefined)
      .sort((a, b) => a.announceSeq - b.announceSeq)
      .map((f) => f.betaReferenceCode!);
    return ok({ referenceCodes });
  });
}

/** W14: clears the codes family-ui showed; a code not held is ignored, so a retry answers the same. */
export async function confirmBetaReferenceCodesShown(
  deps: IntakeDeps,
  input: ConfirmBetaReferenceCodesShownInput,
): Promise<Result<void>> {
  const shown = new Set(input.referenceCodes);
  return deps.store.withSessionLock(input.sessionId, {}, async (tx) => {
    const checklist = await tx.checklist();
    if (checklist?.deletionStartedAt !== undefined) return SESSION_ENDING();
    for (const file of await tx.files()) {
      if (file.betaReferenceCode === undefined || !shown.has(file.betaReferenceCode)) continue;
      if (file.uploadState !== "released") continue;
      await tx.updateFile(file.fileId, { betaReferenceCode: undefined }, { states: ["released"] });
    }
    return ok(undefined);
  });
}

/** R-06: marks the probe's session, creating its checklist row; idempotent. */
export async function markProbeSession(
  deps: IntakeDeps,
  sessionId: SessionId,
): Promise<Result<void>> {
  return deps.store.withSessionLock(sessionId, { create: true }, async (tx) => {
    const checklist = await tx.checklist();
    if (checklist?.deletionStartedAt !== undefined) return SESSION_ENDING();
    await tx.markProbeSession();
    return ok(undefined);
  });
}

import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { BetaConsentId, SessionId } from "@/contracts/types/ids";
import type { BetaConsentLookup } from "@/contracts/types/interfaces/c6";
import { ok } from "@/contracts/server/errors/result";
import { ids } from "@/contracts/server/schemas/primitives";
import { operation } from "@/contracts/standins/operation";

/** The session's beta consent as the stand-in knows it; tests pass a fake. */
export type BetaConsentSource = (sessionId: SessionId) => BetaConsentId | undefined;

/**
 * The `BetaConsentLookup` stand-in (document-intake change note CN-DI4), replacing the
 * injected function of the document-intake stand-in. session-privacy's stand-in records no
 * beta consent, so with no source every session answers `null`.
 */
export class BetaConsentLookupStandIn implements BetaConsentLookup {
  constructor(private readonly source?: BetaConsentSource) {}

  betaConsentFor(sessionId: SessionId): Promise<Result<BetaConsentId | null>> {
    return operation(ids.SessionId, sessionId, async (sid) => ok(this.source?.(sid) ?? null));
  }
}

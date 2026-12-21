import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { SessionLiveness, SessionLivenessAnswer } from "@/contracts/types/interfaces/c6";
import { ok } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import { parseInput } from "@/contracts/server/schemas/parse";
import { ids } from "@/contracts/server/schemas/primitives";

/** What the liveness stand-in reads: the stand-in session store's state of one session. */
export interface SessionStateReader {
  sessionState(sessionId: SessionId): "ACTIVE" | "ENDING" | "ENDED";
}

/**
 * The `SessionLiveness` stand-in (document-intake change note CN-DI4), answering from the
 * session-privacy stand-in's store until session-privacy is built. `ended` only on a positive
 * read of ENDING or ENDED; any error, a bad ID or no reader wired is `unavailable`, so the
 * sweep never treats a live session as ended.
 */
export class SessionLivenessStandIn implements SessionLiveness {
  constructor(private readonly reader?: SessionStateReader) {}

  async isLive(sessionId: SessionId): Promise<Result<SessionLivenessAnswer>> {
    const parsed = parseInput(ids.SessionId, sessionId);
    if (!parsed.ok || !this.reader) return ok("unavailable");
    try {
      const state = this.reader.sessionState(parsed.value);
      if (state === "ACTIVE") return ok("live");
      if (state === "ENDING" || state === "ENDED") return ok("ended");
      return ok("unavailable");
    } catch {
      log("unit.failure", { code: "STORE_UNAVAILABLE" });
      return ok("unavailable");
    }
  }
}

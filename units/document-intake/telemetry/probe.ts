// The probe label of a call line (infrastructure-design review R-06; observability-design
// section 1; code-generation Step 58). A session the external probe started is marked in the
// record store (migration 0004, `markProbeSession`); this process reads the mark once per session
// and keeps the answer, bounded, so the good-call ratio and the error-rate alerts can leave the
// probe's calls out (`intakeProbe = yes`). The mark is set before the probe's first intake call
// and never changes, so a kept answer cannot go stale; a session's entry goes with its deletion.
import "@/units/document-intake/boundary";
import type { SessionId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import type { IntakeStore } from "@/units/document-intake/store/store";

/** The most sessions whose answer one process keeps; the oldest goes first. */
export const PROBE_CACHE_LIMIT = 10_000;

/** Which sessions are the probe's, as this process knows them. */
export class ProbeSessions {
  private readonly known = new Map<SessionId, boolean>();

  constructor(private readonly store: Pick<IntakeStore, "read">) {}

  /** Records an answer, evicting the oldest past the limit. */
  remember(sessionId: SessionId, probe: boolean): void {
    this.known.delete(sessionId);
    this.known.set(sessionId, probe);
    while (this.known.size > PROBE_CACHE_LIMIT) {
      const oldest = this.known.keys().next().value as SessionId;
      this.known.delete(oldest);
    }
  }

  forget(sessionId: SessionId): void {
    this.known.delete(sessionId);
  }

  /** True when the session is the probe's; a store that cannot be read answers false. */
  async isProbe(sessionId: SessionId): Promise<boolean> {
    const kept = this.known.get(sessionId);
    if (kept !== undefined) return kept;
    const read = await this.store.read(sessionId, async (r) => {
      const checklist = await r.checklist();
      return ok({ exists: checklist !== undefined, probe: checklist?.probeSession === true });
    });
    if (!read.ok) return false;
    // A session with no row yet is not remembered: its row, and any mark, come later.
    if (read.value.exists) this.remember(sessionId, read.value.probe);
    return read.value.probe;
  }

  /** Answers kept (tests). */
  get size(): number {
    return this.known.size;
  }
}

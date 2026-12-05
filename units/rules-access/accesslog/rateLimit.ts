import "server-only";
import { createHmac } from "node:crypto";
import type { Result } from "@/contracts/types/errors";
import { ok } from "@/contracts/server/errors/result";
import type { AccessStore } from "@/units/rules-access/store/accessStore";

/** The counted scopes and their fixed windows (NFR7.11, NFR7.8; security-design.md section 6). */
export const RATE_LIMITS = {
  /** The sign-in routes: 10 a minute per client address. */
  "sign-in": { limit: 10, windowMs: 60_000 },
  /** The internal API: 120 a minute per session record ID. */
  api: { limit: 120, windowMs: 60_000 },
  /** Refused sign-ins with no matching account: logged at most 100 a day per client address. */
  refused: { limit: 100, windowMs: 86_400_000 },
} as const;
/** Which limit a request counts against (NFR7.11). */
export type RateScope = keyof typeof RATE_LIMITS;

/** The answer of one counted request. */
export interface RateDecision {
  readonly allowed: boolean;
  readonly count: number;
}

/**
 * [RateLimiter] (security-design.md section 6): a fixed window per key, one indexed row update per
 * request. The key is the scope plus the first 32 hex characters of an HMAC-SHA-256 of the client
 * address or session record ID under the server's cookie key, so the stored counter names neither
 * (NFR8.1). A store failure is returned (the route answers `STORE_UNAVAILABLE`); it never lets a
 * request through uncounted.
 */
export class RateLimiter {
  constructor(
    private readonly store: AccessStore,
    private readonly key: Buffer,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** The counter key of `subject` in `scope`. */
  keyOf(scope: RateScope, subject: string): string {
    const digest = createHmac("sha256", this.key).update(`${scope}\n${subject}`).digest("hex");
    return `${scope}:${digest.slice(0, 32)}`;
  }

  async hit(scope: RateScope, subject: string): Promise<Result<RateDecision>> {
    const { limit, windowMs } = RATE_LIMITS[scope];
    const at = this.now().getTime();
    const windowStart = new Date(Math.floor(at / windowMs) * windowMs).toISOString();
    const counted = await this.store.hit(this.keyOf(scope, subject), windowStart);
    if (!counted.ok) return counted;
    return ok({ allowed: counted.value <= limit, count: counted.value });
  }
}

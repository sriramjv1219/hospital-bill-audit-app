import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { PinnedSnapshot } from "@/contracts/types/interfaces/units";
import type { RuleSnapshot } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import { deepFreeze } from "@/contracts/standins/operation";
import { canonicalJson } from "@/units/rules-access/library/canonicalJson";
import { buildSnapshot } from "@/units/rules-access/library/snapshotBuilder";
import {
  DEFAULT_CACHE_BOUNDS,
  SnapshotCache,
  type CacheBounds,
} from "@/units/rules-access/library/snapshotCache";
import { formatLabel, istDay, parseLabel } from "@/units/rules-access/library/time";
import type { RulesAccessStore } from "@/units/rules-access/store/store";

/** How long the last pinned snapshot may stand in for a store that is down (reliability design 1). */
export const FALLBACK_MS = 60 * 60 * 1000;

/** What the rule library reader is built with. */
export interface RulesLibraryDeps {
  readonly store: RulesAccessStore;
  /** The clock for the label's day and the fallback age; snapshot building never reads it (BR5.3). */
  readonly now?: () => Date;
  readonly bounds?: CacheBounds;
  readonly fallbackMs?: number;
}

/**
 * Pins and rebuilds snapshots (W1; NFR1.1, NFR3.1, NFR6.1). One instance lives in each
 * long-lived worker process: it holds the label cache, shares one build between concurrent pins for
 * the same label, and keeps the last label `pinSnapshot` itself returned for the one-hour fallback.
 * It never writes: pinning creates no version and no row (BR5.5).
 */
export class RulesLibrary {
  private readonly cache: SnapshotCache;
  private readonly inFlight = new Map<string, Promise<Result<RuleSnapshot>>>();
  private lastPinned: { label: string; readAt: number } | undefined;

  constructor(private readonly deps: RulesLibraryDeps) {
    this.cache = new SnapshotCache(deps.bounds ?? DEFAULT_CACHE_BOUNDS);
  }

  private now(): Date {
    return this.deps.now ? this.deps.now() : new Date();
  }

  /** The cache, for tests and the metrics of observability design 2. */
  get snapshotCache(): SnapshotCache {
    return this.cache;
  }

  /**
   * W1 `pinSnapshot`: the latest version number, today's IST day, the label. A cache hit needs only
   * the one small read of the latest number. If the store is down, the last label this method
   * returned is served for up to an hour, with `usedFallback` set (BR5.8 relaxation, NFR3.1).
   */
  async pin(): Promise<Result<PinnedSnapshot>> {
    const started = Date.now();
    const latest = await this.deps.store.latestVersion();
    if (!latest.ok) return this.fallbackOr(latest);
    if (!latest.value) return fail("NOT_FOUND", "no approved library version yet");
    const label = formatLabel(latest.value.number, istDay(this.now()));
    const built = await this.at(label);
    if (!built.ok) return this.fallbackOr(built);
    this.lastPinned = { label, readAt: this.now().getTime() };
    log("library.pin", { ruleLibraryVersion: label, durationMs: Date.now() - started });
    return ok({ snapshot: built.value, usedFallback: false });
  }

  private fallbackOr(failure: Result<never> & { ok: false }): Result<PinnedSnapshot> {
    if (failure.error.code !== "STORE_UNAVAILABLE" || !this.lastPinned) return failure;
    const { label, readAt } = this.lastPinned;
    const age = this.now().getTime() - readAt;
    const snapshot =
      age < (this.deps.fallbackMs ?? FALLBACK_MS) ? this.cache.get(label) : undefined;
    if (!snapshot) return failure;
    log("library.pin.fallback", { ruleLibraryVersion: label, code: "STORE_UNAVAILABLE" });
    return ok({ snapshot, usedFallback: true });
  }

  /**
   * W1 `snapshotAt`: rebuilds the snapshot of a label from stored rows (BR5.3). A cached label needs
   * no store read. Concurrent calls for a label that is not cached share one build.
   */
  at(label: string): Promise<Result<RuleSnapshot>> {
    const cached = this.cache.get(label);
    if (cached) return Promise.resolve(ok(cached));
    const parsed = parseLabel(label);
    if (!parsed) return Promise.resolve(fail("VALIDATION_FAILED", "not a library label"));
    const running = this.inFlight.get(label);
    if (running) return running;
    const build = this.build(label).finally(() => this.inFlight.delete(label));
    this.inFlight.set(label, build);
    return build;
  }

  private async build(label: string): Promise<Result<RuleSnapshot>> {
    const parsed = parseLabel(label);
    if (!parsed) return fail("VALIDATION_FAILED", "not a library label");
    const started = Date.now();
    const { number, day } = parsed;
    const versions = await this.deps.store.versions([number, number + 1]);
    if (!versions.ok) return versions;
    const own = versions.value.find((v) => v.number === number);
    if (!own) return fail("NOT_FOUND", "no such library version");
    if (day < istDay(own.publishedAt)) return fail("NOT_FOUND", "the day is before the version");
    const next = versions.value.find((v) => v.number === number + 1);
    if (next && day > istDay(next.publishedAt))
      return fail("NOT_FOUND", "the day is after the next version");
    const read = await this.deps.store.snapshotRows(number, day);
    if (!read.ok) return read;
    const built = buildSnapshot({
      number,
      day,
      rows: read.value.rows,
      listVersions: read.value.listVersions,
    });
    if (!built.ok) return built;
    const snapshot = deepFreeze(built.value);
    this.cache.put(label, snapshot, Buffer.byteLength(canonicalJson(snapshot)));
    log("library.build", {
      ruleLibraryVersion: label,
      durationMs: Date.now() - started,
      count: read.value.rows.length,
    });
    return ok(snapshot);
  }

  /** The worker's start-up warm-up (Q2 A): pins the latest label once; a failure is not fatal. */
  async warmUp(): Promise<void> {
    await this.pin();
  }
}

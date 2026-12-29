// The return check (family-ui code generation Step 45; NFR8.5, NFR3.2; BR1.5; security design
// section 9; NFR Design R-08; Infrastructure Design R-07). When a tab holding check data comes back
// into view the cover is already up; this runner reads `GET /session/status`, then the same-check
// read, and sorts the answer into five classes:
// - same: the cover lifts;
// - ended (a 401): the tab ends as BR1.4 says; the cover stays until the full load;
// - other: the tab wipes and loads `/` without posting; the cover stays;
// - offline: the cover lifts at once with the offline message, and the check runs again on the
//   `online` event and every 30 s while the tab is visible;
// - no answer (nothing within 5 s, 429, 500, 503): the cover stays; after 5 s its text changes to
//   "We can't check your session right now…" with "Try again"; retries after 10, 20 and 40 s, then
//   every 60 s. A read still in flight is abandoned at the `api()` timeout (15 s) before a retry.
//   A "no answer" after an offline lift raises the cover again with that text (R-08 step 3).
// R-07 step 4 adds "unproven": the caller decides by address (keep local files on `/upload`, else
// wipe and load `/`). The runner holds timers and an attempt number, never bill data.
import type { GuardedFile } from "@/units/family-ui/api/guards";
import { failureVerdict, type SameResult } from "./sameCheck";

/** After this long with no answer, the cover's text changes (section 9). */
export const UNANSWERED_TEXT_MS = 5_000;
/** The automatic retries after "no answer": 10, 20 and 40 s, then every 60 s. */
export const RETRY_DELAYS_MS = [10_000, 20_000, 40_000] as const;
/** The retry interval after the listed ones (the idle-status cadence). */
export const RETRY_EVERY_MS = 60_000;
/** While lifted as offline and visible, the check runs again this often. */
export const OFFLINE_RECHECK_MS = 30_000;

/** What the cover shows: the first text, the "can't check" text with "Try again", or nothing. */
export type CoverState = "checking" | "unanswered" | undefined;

/** What the runner needs from the provider. */
export interface ReturnCheckDeps {
  /** `GET /session/status` with `quiet401`: resolves on 200, throws a `FamilyError` otherwise. */
  readStatus(): Promise<void>;
  /** The same-check read (`stillSameCheck` over the held IDs at call time). */
  sameCheck(): Promise<SameResult>;
  /** False when `navigator.onLine` is false: no read is sent and the class is "offline". */
  isOnline(): boolean;
  /** True while the tab is visible: retries and rechecks run only then. */
  isVisible(): boolean;
  /** Sets the cover. */
  setCover(state: CoverState): void;
  /** Shows the offline message (the cover lifted as offline). */
  showOffline(): void;
  /** The "same" class: anything the offline lift showed is cleared. */
  onSame(): void;
  /** A 401: BR1.4 with the posting rule. */
  onEnded(): void;
  /** Another check: wipe and load `/`, no post. */
  onOther(): void;
  /** R-07 step 4: the listing could not be proven to be the tab's own. */
  onUnproven(files: readonly GuardedFile[]): void;
}

/** The class one run ended in (exported for the tests). */
export type ReturnClass = "same" | "ended" | "other" | "offline" | "no-answer" | "unproven";

/** One tab's return check. `start()` on each return to view; `stop()` on hide and at an ending. */
export class ReturnCheck {
  private readonly deps: ReturnCheckDeps;
  private attempt = 0;
  private retries = 0;
  private liftedOffline = false;
  private textTimer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private running = false;

  constructor(deps: ReturnCheckDeps) {
    this.deps = deps;
  }

  /** A return to view: a fresh schedule, the cover already up (the caller raised it). */
  start(): void {
    this.stop();
    this.retries = 0;
    this.liftedOffline = false;
    this.deps.setCover("checking");
    this.textTimer = setTimeout(() => this.deps.setCover("unanswered"), UNANSWERED_TEXT_MS);
    void this.run();
  }

  /** "Try again" on the cover: the whole check again, at once. */
  tryAgain(): void {
    this.clearRetry();
    void this.run();
  }

  /** The `online` event: re-run when lifted as offline. */
  online(): void {
    if (this.liftedOffline && this.deps.isVisible()) {
      this.clearRetry();
      void this.run();
    }
  }

  /** Stops every timer and drops any answer still in flight. */
  stop(): void {
    this.attempt += 1;
    this.running = false;
    this.clearRetry();
    if (this.textTimer !== undefined) clearTimeout(this.textTimer);
    this.textTimer = undefined;
  }

  /** True while a run is waiting for its reads. */
  get busy(): boolean {
    return this.running;
  }

  private clearRetry(): void {
    if (this.retryTimer !== undefined) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
  }

  private schedule(delay: number): void {
    this.clearRetry();
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      if (this.deps.isVisible()) void this.run();
    }, delay);
  }

  private async classify(): Promise<{ cls: ReturnClass; files?: readonly GuardedFile[] }> {
    if (!this.deps.isOnline()) return { cls: "offline" };
    try {
      await this.deps.readStatus();
    } catch (error) {
      const verdict = failureVerdict(error);
      // A status 403 is not a same-check answer; only the uploads read's 403 means "other".
      return { cls: verdict === "other" ? "no-answer" : verdict };
    }
    const result = await this.deps.sameCheck();
    return result.files ? { cls: result.verdict, files: result.files } : { cls: result.verdict };
  }

  private async run(): Promise<void> {
    const attempt = ++this.attempt;
    this.running = true;
    const { cls, files } = await this.classify();
    if (attempt !== this.attempt) return;
    this.running = false;
    this.apply(cls, files);
  }

  private apply(cls: ReturnClass, files: readonly GuardedFile[] | undefined): void {
    switch (cls) {
      case "same":
        this.stop();
        this.liftedOffline = false;
        this.deps.setCover(undefined);
        this.deps.onSame();
        return;
      case "ended":
        this.stop();
        this.deps.onEnded();
        return;
      case "other":
        this.stop();
        this.deps.onOther();
        return;
      case "unproven":
        this.stop();
        this.deps.onUnproven(files ?? []);
        return;
      case "offline":
        if (this.textTimer !== undefined) clearTimeout(this.textTimer);
        this.textTimer = undefined;
        this.liftedOffline = true;
        this.deps.setCover(undefined);
        this.deps.showOffline();
        this.schedule(OFFLINE_RECHECK_MS);
        return;
      case "no-answer": {
        if (this.liftedOffline) {
          // R-08 step 3: the cover goes back up with the "can't check" text and the retries.
          this.liftedOffline = false;
          this.retries = 0;
          this.deps.setCover("unanswered");
        }
        const delay = RETRY_DELAYS_MS[this.retries] ?? RETRY_EVERY_MS;
        this.retries += 1;
        this.schedule(delay);
        return;
      }
    }
  }
}

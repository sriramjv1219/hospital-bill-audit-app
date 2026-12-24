// The worker gauges (BR8.1; NFR18.1, NFR18.2; observability-design sections 1, 3 and 4;
// code-generation Step 37). Every 60 s (scaled) each worker sends `case-processing.queue` (queued
// jobs and the oldest one's age) and `case-processing.running` (its own running jobs). When the
// oldest queued job is older than the queue-age threshold (60 s, a setting) it raises
// `alert.case-processing.queue-age`, at most once per 5 minutes per worker. The "no worker" alert is
// the absence of the queue gauge for 3 minutes, so the gauges keep going through the drain. No gauge
// carries an ID.
import "@/units/case-processing/boundary";
import { systemClock, type Millis, type ProcessingClock } from "@/units/case-processing/boundary";
import type { ProcessingSettings } from "@/contracts/server/config/processingConfig";
import { raiseAlert } from "@/contracts/server/log/alerts";
import { log } from "@/contracts/server/log/logger";
import type { ProcessingStore } from "@/units/case-processing/store/store";

/** The least time between two queue-age alerts from one worker (observability-design section 4). */
export const QUEUE_AGE_ALERT_GAP_MS = 5 * 60 * 1000;

/** What the gauges are built with. */
export interface GaugesDeps {
  readonly store: Pick<ProcessingStore, "queueGauge" | "runningCount">;
  readonly settings: ProcessingSettings;
  /** The worker's holder name, for its own running count. */
  readonly holder: string;
  readonly clock?: ProcessingClock;
}

/** One worker's gauges. */
export class Gauges {
  private timer: ReturnType<typeof setInterval> | undefined;
  private lastAlertAt: Millis | undefined;
  private readonly clock: ProcessingClock;

  constructor(private readonly deps: GaugesDeps) {
    this.clock = deps.clock ?? systemClock;
  }

  /** Sends at once, then every 60 s (unref'd). */
  start(): Promise<void> {
    if (!this.timer) {
      this.timer = setInterval(() => void this.send(), this.deps.settings.durations.gauges);
      (this.timer as { unref?: () => void }).unref?.();
    }
    return this.send();
  }

  /** Stops the gauges (the worker exits). */
  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  /** One round of gauges. */
  async send(): Promise<void> {
    const { store, settings, holder } = this.deps;
    const queue = await store.queueGauge();
    if (queue.ok) {
      log("case-processing.queue", {
        count: queue.value.queued,
        durationMs: queue.value.oldestAgeMs,
      });
      this.maybeAlert(queue.value.oldestAgeMs, settings.queueAgeAlertMs);
    } else {
      log("unit.failure", { code: queue.error.code });
    }
    const running = await store.runningCount(holder);
    if (running.ok) log("case-processing.running", { count: running.value });
    else log("unit.failure", { code: running.error.code });
  }

  private maybeAlert(oldestAgeMs: number, thresholdMs: number): void {
    if (oldestAgeMs <= thresholdMs) return;
    const now = this.clock.now();
    if (this.lastAlertAt !== undefined && now - this.lastAlertAt < QUEUE_AGE_ALERT_GAP_MS) return;
    this.lastAlertAt = now;
    raiseAlert("alert.case-processing.queue-age", { durationMs: oldestAgeMs });
  }
}

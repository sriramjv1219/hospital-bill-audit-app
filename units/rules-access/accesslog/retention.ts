import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { ScheduledJob } from "@/contracts/types/interfaces/c6";
import { ok } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import type { AccessStore } from "@/units/rules-access/store/accessStore";

/**
 * [RetentionJob] (NFR7.8; security-design.md section 5), a daily contracts `ScheduledJob` in the worker.
 * It calls the one narrow store function owned by the retention role, which removes access-log rows
 * older than 180 days whose audit copy was sent, sent outbox rows, used or expired login states and
 * old counters. It records its run as the `accesslog.retention` event with the number of rows removed,
 * which the monitoring design alerts on when missing for 36 hours; the access log's fixed action list
 * has no retention word, so the run is not an access-log row (see the Bolt 12 code summary).
 */
export class RetentionJob implements ScheduledJob {
  readonly name = "access-log-retention";
  readonly schedule = "daily";
  readonly intervalSeconds = 86_400;

  constructor(private readonly store: AccessStore) {}

  async run(): Promise<Result<{ processed: number }>> {
    const started = Date.now();
    const removed = await this.store.runRetention();
    if (!removed.ok) return removed;
    const { logRows, outboxRows, loginRows, counterRows } = removed.value;
    const processed = logRows + outboxRows + loginRows + counterRows;
    log("accesslog.retention", {
      step: "access-log-retention",
      count: logRows,
      durationMs: Date.now() - started,
    });
    return ok({ processed });
  }
}

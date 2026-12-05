import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { ScheduledJob } from "@/contracts/types/interfaces/c6";
import { ok, okVoid } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import type { AccessLogEntry } from "@/units/rules-access/model/access";
import type { AccessStore } from "@/units/rules-access/store/accessStore";

/** Where the audit copy goes: the logging service's separate 180-day stream (observability design 1). */
export interface AuditSink {
  /** Accepts the copies; a failure leaves them unsent, to be tried again on the next run. */
  send(entries: readonly AccessLogEntry[]): Promise<Result<void>>;
}

/** The default sink: one `accesslog.entry` line per entry through the allow-list logger (CN-15). */
export const LOG_AUDIT_SINK: AuditSink = {
  async send(entries) {
    for (const e of entries) {
      log("accesslog.entry", {
        accessLogId: e.accessLogId,
        ...(e.staffId ? { staffId: e.staffId } : {}),
        entryAt: e.at,
        accessAction: e.action,
        accessTargetType: e.targetType,
        ...(e.targetId !== undefined ? { accessTargetId: e.targetId } : {}),
        accessOutcome: e.outcome,
        accessChannel: e.channel,
        ...(e.marker ? { accessMarker: e.marker } : {}),
      });
    }
    return okVoid();
  },
};

/** Copies per batch, and batches per run, so one run is bounded however far behind it is. */
const BATCH = 200;
const MAX_BATCHES = 50;

/**
 * The audit relay (security-design.md section 5), a contracts `ScheduledJob` in the worker. Each run
 * sends every unsent copy, oldest first, and marks it sent only after the sink accepted it; a copy the
 * sink refused stays unsent and goes on the next run (at least once; the entry ID lets the logging
 * service drop a repeat). The contracts job runner allows 60 seconds at the shortest, not the 10 s the
 * infrastructure specification names: see the Bolt 12 code summary.
 */
export class AuditRelay implements ScheduledJob {
  readonly name = "access-log-relay";
  readonly schedule = "every minute";
  readonly intervalSeconds = 60;

  constructor(
    private readonly store: AccessStore,
    private readonly sink: AuditSink = LOG_AUDIT_SINK,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async run(): Promise<Result<{ processed: number }>> {
    let processed = 0;
    for (let batch = 0; batch < MAX_BATCHES; batch += 1) {
      const pending = await this.store.pendingOutbox(BATCH);
      if (!pending.ok) return pending;
      if (pending.value.length === 0) break;
      const entries = pending.value.map((row) => row.entry);
      const sent = await this.sink.send(entries);
      if (!sent.ok) return sent;
      const marked = await this.store.markSent(
        entries.map((e) => e.accessLogId),
        this.now().toISOString(),
      );
      if (!marked.ok) return marked;
      processed += entries.length;
      if (pending.value.length < BATCH) break;
    }
    return ok({ processed });
  }
}

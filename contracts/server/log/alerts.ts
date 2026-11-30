import "server-only";
import type { AlertEvent } from "@/contracts/server/log/events";
import { writeAlert, type LogFields } from "@/contracts/server/log/logger";

/**
 * Raises an alert (BR5.6, BR6.4, BR7.2, R-02). Until the alerting service is chosen with
 * hosting (OQ2), an alert is a log line marked `alert: true`, written through the
 * allow-list logger, so it carries no bill content.
 */
export function raiseAlert(event: AlertEvent, fields: LogFields = {}): void {
  writeAlert(event, fields);
}

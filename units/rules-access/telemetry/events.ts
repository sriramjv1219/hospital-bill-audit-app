import "server-only";
import type { LogEvent } from "@/contracts/server/log/events";
import { registerLogValueValidator } from "@/contracts/server/log/logger";
import { CHANGE_KINDS } from "@/units/rules-access/model/library";

/**
 * The rules-access log events (observability-design.md section 1; change note CN-13). The outcome
 * is carried in the fixed event name, never in a free field. Adding an event is an additive change
 * to the contracts logger's closed list.
 */
export const RULES_ACCESS_EVENTS = [
  "library.pin",
  "library.pin.fallback",
  "library.build",
  "library.change.proposed",
  "library.change.approved",
  "library.change.stale",
  "library.import",
  "library.sync",
  "auth.sign-in",
  "auth.sign-in.refused",
  "auth.step-up",
  "auth.rate-limited",
  "accesslog.write",
  "accesslog.write.failed",
  "accesslog.retention",
  "accesslog.entry",
  "auth.sign-out",
  "library.change.withdrawn",
  "library.check.switched",
  "library.check.promoted",
  "auth.account.anonymised",
  "store.call",
  "store.call.failed",
] as const satisfies readonly LogEvent[];

/**
 * Registers this unit's label check with the allow-list logger (observability-design.md section 1):
 * `changeKind` is kept only when it is one of the five fixed kinds, so a label can never carry free
 * text. Anything else is dropped (NFR8.1, NFR18.4).
 */
export function registerRulesAccessLabels(): void {
  const kinds = new Set<string>(CHANGE_KINDS);
  registerLogValueValidator("rules-access", "changeKind", (value) => kinds.has(value));
}

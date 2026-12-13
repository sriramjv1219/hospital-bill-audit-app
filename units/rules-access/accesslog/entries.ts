import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { StaffId } from "@/contracts/types/ids";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import { ID_KINDS, idPattern } from "@/contracts/server/ids/kinds";
import { newId } from "@/contracts/server/ids/newId";
import { log, registerLogValueValidator } from "@/contracts/server/log/logger";
import {
  ACCESS_LOG_ACTIONS,
  ACCESS_LOG_CHANNELS,
  ACCESS_LOG_MARKERS,
  ACCESS_LOG_TARGET_TYPES,
  type AccessLogAction,
  type AccessLogChannel,
  type AccessLogMarker,
  type AccessLogTargetType,
} from "@/contracts/server/vocabulary/vocabulary";
import type { IdKind } from "@/contracts/types/ids";
import { AccessLogEntry, SnapshotLabelTarget } from "@/units/rules-access/model/access";
import type { AccessStore } from "@/units/rules-access/store/accessStore";

/** What a caller asks the writer to record; the ID and the time are the writer's (BR11.1). */
export interface EntryInput {
  /** Absent only for a refused sign-in with no account and for the set-up commands (BR9.3, BR9.9). */
  readonly staffId?: StaffId;
  readonly action: AccessLogAction;
  readonly targetType: AccessLogTargetType;
  readonly targetId?: string;
  readonly outcome: "allowed" | "denied";
  readonly channel: AccessLogChannel;
  /** The fixed marker `anonymised`, only on an `account-deactivated` entry (NFR8.3; CN-16). */
  readonly marker?: AccessLogMarker;
}

/** The ID kinds a target may be: every kind that is not scoped to a family's session (BR11.5). */
const TARGET_KINDS = (Object.keys(ID_KINDS) as IdKind[]).filter(
  (kind) => !ID_KINDS[kind].sessionScoped,
);
const TARGET_PATTERNS = TARGET_KINDS.map(idPattern);

/** Actions and target types that never name a target (BR11.5, BR11.6). */
const NO_TARGET_ACTIONS: ReadonlySet<AccessLogAction> = new Set(["sign-in-refused"]);
const NO_TARGET_TYPES: ReadonlySet<AccessLogTargetType> = new Set(["access-log"]);

/** Whether `value` may be the target of an entry: an ID of a non-session kind, or a snapshot label. */
export function isAllowedTarget(value: string): boolean {
  return TARGET_PATTERNS.some((p) => p.test(value)) || SnapshotLabelTarget.safeParse(value).success;
}

/**
 * Checks an entry against BR11.5 before anything is written: fixed lists, a target that is an ID of a
 * contracts kind (a snapshot label only for an export), no target where the action allows none, and at
 * most 80 characters. A refusal is `VALIDATION_FAILED` naming the field, never the value.
 */
export function checkEntry(input: EntryInput): Result<void> {
  if (!(ACCESS_LOG_ACTIONS as readonly string[]).includes(input.action))
    return fail("VALIDATION_FAILED", "action");
  if (!(ACCESS_LOG_TARGET_TYPES as readonly string[]).includes(input.targetType))
    return fail("VALIDATION_FAILED", "targetType");
  if (!(ACCESS_LOG_CHANNELS as readonly string[]).includes(input.channel))
    return fail("VALIDATION_FAILED", "channel");
  if (
    input.marker !== undefined &&
    (!(ACCESS_LOG_MARKERS as readonly string[]).includes(input.marker) ||
      input.action !== "account-deactivated")
  )
    return fail("VALIDATION_FAILED", "marker");
  if (input.targetId === undefined) return okVoid();
  if (NO_TARGET_ACTIONS.has(input.action) || NO_TARGET_TYPES.has(input.targetType))
    return fail("VALIDATION_FAILED", "targetId");
  if (input.targetId.length > 80) return fail("VALIDATION_FAILED", "targetId");
  const isId = TARGET_PATTERNS.some((p) => p.test(input.targetId as string));
  const isLabel =
    input.action === "export" && SnapshotLabelTarget.safeParse(input.targetId).success;
  return isId || isLabel ? okVoid() : fail("VALIDATION_FAILED", "targetId");
}

/**
 * Registers the value checks of the access-log labels with the allow-list logger (CN-15), so the audit
 * copy carries each field only when it is a word of its fixed list or an allowed target.
 */
export function registerAccessLogLabels(): void {
  const actions = new Set<string>(ACCESS_LOG_ACTIONS);
  const targets = new Set<string>(ACCESS_LOG_TARGET_TYPES);
  const channels = new Set<string>(ACCESS_LOG_CHANNELS);
  registerLogValueValidator("rules-access", "accessAction", (v) => actions.has(v));
  registerLogValueValidator("rules-access", "accessTargetType", (v) => targets.has(v));
  registerLogValueValidator(
    "rules-access",
    "accessOutcome",
    (v) => v === "allowed" || v === "denied",
  );
  registerLogValueValidator("rules-access", "accessChannel", (v) => channels.has(v));
  registerLogValueValidator("rules-access", "accessTargetId", isAllowedTarget);
  const markers = new Set<string>(ACCESS_LOG_MARKERS);
  registerLogValueValidator("rules-access", "accessMarker", (v) => markers.has(v));
}

/**
 * [AccessLogWriter] (security-design.md section 5): validates and appends one entry, with its outbox
 * row, at the server's clock in UTC. A failed write is returned to the caller, which refuses the
 * action (BR11.2); nothing is kept in memory to write later.
 */
export class AccessLogWriter {
  constructor(
    private readonly store: AccessStore,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async write(input: EntryInput): Promise<Result<AccessLogEntry>> {
    const checked = checkEntry(input);
    if (!checked.ok) return checked;
    const entry: AccessLogEntry = {
      accessLogId: newId("AccessLogId"),
      ...(input.staffId ? { staffId: input.staffId } : {}),
      at: this.now().toISOString(),
      action: input.action,
      targetType: input.targetType,
      ...(input.targetId !== undefined ? { targetId: input.targetId } : {}),
      outcome: input.outcome,
      channel: input.channel,
      ...(input.marker ? { marker: input.marker } : {}),
    };
    const parsed = AccessLogEntry.safeParse(entry);
    if (!parsed.success) return fail("VALIDATION_FAILED", "entry");
    const written = await this.store.appendLog(parsed.data);
    if (!written.ok) {
      log("accesslog.write.failed", { code: written.error.code });
      return written;
    }
    log("accesslog.write", { accessAction: entry.action, accessOutcome: entry.outcome });
    return ok(parsed.data);
  }
}

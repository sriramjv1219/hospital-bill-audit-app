import "server-only";
import { z } from "zod";
import { ids, instant } from "@/contracts/server/schemas/primitives";
import {
  ACCESS_LOG_ACTIONS,
  ACCESS_LOG_CHANNELS,
  ACCESS_LOG_MARKERS,
  ACCESS_LOG_TARGET_TYPES,
  STAFF_ROLES,
} from "@/contracts/server/vocabulary/vocabulary";
import { LibraryLabel } from "@/units/rules-access/model/library";

/*
 * The stored shapes of internal access (entities.md: StaffAccount, StaffSession, AccessLogEntry;
 * security-design.md sections 1, 2, 5 and 6). Strict zod shapes: an unknown field is refused
 * (NFR7.7; TS-7). Instants are UTC. Nothing here holds a token, a password or a provider secret:
 * a session keeps only the SHA-256 of its cookie token (NFR7.4, BR9.2), and a login state only
 * the SHA-256 of its `state` value.
 */

/** A staff role (FR15.2). */
export const Role = z.enum(STAFF_ROLES);
/** A staff role. */
export type Role = z.output<typeof Role>;

/** One to three roles, each at most once (BR9.5). */
export const Roles = z
  .array(Role)
  .min(1)
  .max(3)
  .refine((roles) => new Set(roles).size === roles.length, { message: "a role is listed twice" });

/** A SHA-256 digest as 64 lower-case hex characters. */
export const Sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);

/** The placeholder that replaces an anonymised account's display name and subject (NFR8.3). */
export function anonymisedPlaceholder(staffId: string): string {
  return `former-${staffId}`;
}

/**
 * One staff member who may use the internal tools; deactivated, never deleted (BR9.6). An
 * anonymised account (NFR8.3) is inactive for good, and its display name and identity subject are
 * both the placeholder `former-` plus its staff ID; the staff ID itself stays, so the change log
 * still names who acted.
 */
export const StaffAccount = z
  .strictObject({
    staffId: ids.StaffId,
    displayName: z.string().min(1).max(100),
    roles: Roles,
    /** The identity provider's issuer; the account is bound to issuer and subject together (NFR7.14). */
    issuer: z.string().min(1).max(256),
    /** The provider's stable subject (entities.md signInMethodRef); never a password or a secret. */
    subject: z.string().min(1).max(256),
    active: z.boolean(),
    createdAt: instant,
    /** Absent for the first ops account made by the set-up command (BR9.3). */
    createdBy: ids.StaffId.optional(),
    deactivatedAt: instant.optional(),
    /** When the account was anonymised (NFR8.3); it can never be reactivated afterwards. */
    anonymisedAt: instant.optional(),
    /** The ops user who anonymised it. */
    anonymisedBy: ids.StaffId.optional(),
  })
  .refine((a) => (a.anonymisedAt === undefined) === (a.anonymisedBy === undefined), {
    message: "anonymisedAt and anonymisedBy go together (NFR8.3)",
    path: ["anonymisedBy"],
  })
  .refine(
    (a) =>
      a.anonymisedAt === undefined ||
      (!a.active &&
        a.displayName === anonymisedPlaceholder(a.staffId) &&
        a.subject === anonymisedPlaceholder(a.staffId)),
    {
      message: "an anonymised account is inactive and holds only the placeholder (NFR8.3)",
      path: ["anonymisedAt"],
    },
  );
/** A staff account. */
export type StaffAccount = z.output<typeof StaffAccount>;

/** Why a session ended (BR9.2). */
export const SessionEndReason = z.enum([
  "signed-out",
  "idle",
  "expired",
  "deactivated",
  "replaced",
  "subject-replaced",
]);
/** Why a session ended. */
export type SessionEndReason = z.output<typeof SessionEndReason>;

/** A signed-in staff session behind the `hbc_staff` cookie (entities.md StaffSession; NFR7.4, NFR7.5). */
export const StaffSession = z.strictObject({
  /** A non-secret record ID, safe in the access log; never the cookie value. */
  staffSessionId: ids.StaffSessionId,
  /** SHA-256 of the cookie token; the token itself is never stored (BR9.2, BR12.3). */
  tokenHash: Sha256Hex,
  staffId: ids.StaffId,
  startedAt: instant,
  lastActivityAt: instant,
  /** `startedAt` plus 8 hours (NFR7.5). */
  expiresAt: instant,
  /** When the session last proved a second factor; step-up needs it within 10 minutes (NFR7.5). */
  lastSecondFactorAt: instant.optional(),
  endedAt: instant.optional(),
  endReason: SessionEndReason.optional(),
});
/** A staff session. */
export type StaffSession = z.output<typeof StaffSession>;

/** Where an access-log entry came from. */
export const Channel = z.enum(ACCESS_LOG_CHANNELS);

/** One line of the access log (entities.md AccessLogEntry; BR11.5): IDs and fixed words only. */
export const AccessLogEntry = z
  .strictObject({
    accessLogId: ids.AccessLogId,
    /** Absent only for a refused sign-in with no account and for the set-up command (BR9.3, BR9.9). */
    staffId: ids.StaffId.optional(),
    at: instant,
    action: z.enum(ACCESS_LOG_ACTIONS),
    targetType: z.enum(ACCESS_LOG_TARGET_TYPES),
    /** An ID of a contracts kind, or a snapshot label for an export; at most 80 characters. */
    targetId: z.string().min(1).max(80).optional(),
    outcome: z.enum(["allowed", "denied"]),
    channel: Channel,
    /** A fixed marker; only `anonymised`, only on an `account-deactivated` entry (NFR8.3; CN-16). */
    marker: z.enum(ACCESS_LOG_MARKERS).optional(),
  })
  .refine((e) => e.marker === undefined || e.action === "account-deactivated", {
    message: "only an account-deactivated entry carries the anonymised marker",
    path: ["marker"],
  });
/** An access-log entry. */
export type AccessLogEntry = z.output<typeof AccessLogEntry>;

/** An access-log entry waiting to be copied to the logging service (security-design.md section 5). */
export const OutboxRow = z.strictObject({
  entry: AccessLogEntry,
  sentAt: instant.optional(),
});
/** An outbox row. */
export type OutboxRow = z.output<typeof OutboxRow>;

/** What a login state is for (security-design.md sections 1 and 2). */
export const LoginPurpose = z.enum(["sign-in", "step-up"]);
/** What a login state is for. */
export type LoginPurpose = z.output<typeof LoginPurpose>;

/** The server-side record of one sign-in attempt's `state`, used once within 10 minutes (NFR7.14). */
export const LoginState = z.strictObject({
  /** SHA-256 of the `state` value sent to the provider. */
  stateHash: Sha256Hex,
  purpose: LoginPurpose,
  /** For a step-up: the session it is bound to. */
  staffSessionId: ids.StaffSessionId.optional(),
  createdAt: instant,
  expiresAt: instant,
  usedAt: instant.optional(),
});
/** A login state. */
export type LoginState = z.output<typeof LoginState>;

/** A fixed-window request counter (security-design.md section 6; TS-6). */
export const RateCounter = z.strictObject({
  /** `<scope>:<SHA-256 prefix of the client address or session record ID>`; never the raw address. */
  counterKey: z.string().regex(/^[a-z-]{1,20}:[0-9a-f]{32}$/),
  windowStart: instant,
  count: z.int().min(1),
});
/** A request counter. */
export type RateCounter = z.output<typeof RateCounter>;

/** The value check for an access-log target ID that names a snapshot (BR11.5). */
export const SnapshotLabelTarget = LibraryLabel;

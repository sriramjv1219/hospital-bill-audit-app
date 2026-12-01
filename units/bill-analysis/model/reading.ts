import "server-only";
import { z } from "zod";
import {
  fraction,
  ids,
  instant,
  sha256Hex,
  versionLabel,
} from "@/contracts/server/schemas/primitives";
import { Position, ReadLine, ReadValue } from "@/contracts/server/schemas/shapes";

/*
 * The reading part of the bill-analysis entity model (entities.md Part 1). Strict zod shapes:
 * an unknown field at any depth is refused (NFR7.4).
 */

/** The page-reading states (functional-spec.md section 3). */
export const READING_STATES = ["read", "unreadable", "failed"] as const;
/** The adapter failure codes a failed reading keeps (entities.md, `failureCode`; BR1.2). */
export const FAILURE_CODES = [
  "READ_TIMEOUT",
  "READ_REJECTED",
  "SERVICE_UNAVAILABLE",
  "INTERNAL",
] as const;
/** Why a line could not be read (entities.md UnreadLine). */
export const UNREAD_REASONS = ["non-latin-script", "illegible", "reader-reported"] as const;

/** The most line rows and unread lines one page may hold (C3 PageReading). */
export const MAX_ROWS = 2000;

/**
 * The header fields that hold the six restricted values: name, UHID or IP number, phone,
 * address, policy number and printed age (security-design.md section 3; BR1.7). They are
 * sealed before a reading is stored and opened only by DOC-03 and the age-band derivation.
 */
export const RESTRICTED_FIELDS = [
  "patientName",
  "uhid",
  "ipNumber",
  "phone",
  "address",
  "policyNumber",
  "patientAge",
] as const;
/** A header field holding a restricted value. */
export type RestrictedField = (typeof RESTRICTED_FIELDS)[number];

const RESTRICTED_SET: ReadonlySet<string> = new Set(RESTRICTED_FIELDS);

/** True when a header field holds a restricted value (BR1.7). */
export function isRestrictedField(field: string): field is RestrictedField {
  return RESTRICTED_SET.has(field);
}

/** A key ID of the identifier key ring: `key_` and up to 60 label characters. */
export const KeyId = z.string().regex(/^key_[A-Za-z0-9_-]{1,60}$/);

const base64url = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[A-Za-z0-9_-]+$/);

/**
 * A restricted value sealed with AES-256-GCM: the key ID, the 96-bit nonce and the ciphertext
 * with its tag, in URL-safe base64 (security-design.md section 3; TS-3).
 */
export const SealedValue = z.strictObject({
  keyId: KeyId,
  nonce: base64url(16).length(16),
  ciphertext: base64url(4096),
});

/** A header value as stored: restricted values sealed, every other value as printed. */
export const StoredHeaderValue = z.union([
  ReadValue,
  z.strictObject({
    field: z.enum(RESTRICTED_FIELDS),
    sealed: SealedValue,
    confidence: fraction,
    position: Position,
  }),
]);

/** A line that could not be read; only its amount text is kept (BR1.4). */
export const UnreadLine = z.strictObject({
  position: Position,
  reason: z.enum(UNREAD_REASONS),
  amountText: z.string().max(2000).optional(),
});

const pageOfPage = z.strictObject({
  current: z.int().min(1).optional(),
  total: z.int().min(1).optional(),
});

/**
 * The stored reading of one page (entities.md ExtractionResult): one per page, replaced on a
 * re-read. Values are kept as printed; parsing happens when the bill model is built (BR1.1).
 */
export const ExtractionRecord = z
  .strictObject({
    schemaVersion: z.literal(1),
    extractionId: ids.ExtractionId,
    sessionId: ids.SessionId,
    fileId: ids.FileId,
    pageId: ids.PageId,
    pageNumber: z.int().min(1).max(1000),
    documentType: z.string().min(1).max(64),
    state: z.enum(READING_STATES),
    failureCode: z.enum(FAILURE_CODES).optional(),
    readerName: versionLabel.optional(),
    readerVersion: versionLabel.optional(),
    legibility: fraction.optional(),
    pageOfPage: pageOfPage.optional(),
    pageFingerprint: sha256Hex.optional(),
    headerFields: z.array(StoredHeaderValue).max(200),
    lineRows: z.array(ReadLine).max(MAX_ROWS),
    totals: z.array(ReadValue).max(200),
    dischargeSummaryFields: z.array(ReadValue).max(200),
    unreadLines: z.array(UnreadLine).max(MAX_ROWS),
    readAt: instant,
  })
  .superRefine((record, ctx) => {
    if ((record.state === "failed") !== (record.failureCode !== undefined)) {
      ctx.addIssue({ code: "custom", message: "failureCode is kept exactly when state is failed" });
    }
    const holdsValues =
      record.headerFields.length +
        record.lineRows.length +
        record.totals.length +
        record.dischargeSummaryFields.length +
        record.unreadLines.length >
      0;
    if (record.state !== "read" && holdsValues) {
      ctx.addIssue({ code: "custom", message: "only a read page keeps values (BR1.2, BR1.3)" });
    }
    if (record.state === "read" && (!record.readerName || !record.readerVersion)) {
      ctx.addIssue({ code: "custom", message: "a read page records its reader (BR1.1)" });
    }
  });

/** A stored page reading. */
export type ExtractionRecord = z.output<typeof ExtractionRecord>;
/** A header value as stored. */
export type StoredHeaderValue = z.output<typeof StoredHeaderValue>;
/** A sealed restricted value. */
export type SealedValue = z.output<typeof SealedValue>;
/** An unread line. */
export type UnreadLine = z.output<typeof UnreadLine>;

import "server-only";
import { z } from "zod";
import type { IdKind } from "@/contracts/types/ids";
import { ID_KINDS, NAMED_PART_MAX, idPattern } from "@/contracts/shared/library/ids";
import { calendarDate } from "@/contracts/shared/library/dates";
import { PAISE_BOUND, signOf, type MoneyField } from "@/contracts/server/money/policy";

/**
 * The schema of one ID kind: its prefix plus exactly 22 URL-safe base64 characters, or
 * the named pattern for `CheckId`; branded so kinds cannot stand in for each other
 * (BR3.1, BR3.2).
 */
export function idSchema<K extends IdKind>(kind: K) {
  const def = ID_KINDS[kind];
  const max =
    def.formation === "named" ? def.prefix.length + NAMED_PART_MAX : def.prefix.length + 22;
  return z.string().max(max).regex(idPattern(kind)).brand<K>();
}

/** One schema per ID kind (BR3.1). */
export const ids = {
  SessionId: idSchema("SessionId"),
  FileId: idSchema("FileId"),
  PageId: idSchema("PageId"),
  CaseId: idSchema("CaseId"),
  LineId: idSchema("LineId"),
  CorrectionId: idSchema("CorrectionId"),
  ExtractionId: idSchema("ExtractionId"),
  JobId: idSchema("JobId"),
  CheckRunId: idSchema("CheckRunId"),
  FindingId: idSchema("FindingId"),
  ReportId: idSchema("ReportId"),
  StaffId: idSchema("StaffId"),
  TestBillId: idSchema("TestBillId"),
  ChangeId: idSchema("ChangeId"),
  AccuracyRunId: idSchema("AccuracyRunId"),
  PromotionId: idSchema("PromotionId"),
  BetaConsentId: idSchema("BetaConsentId"),
  BillDocumentId: idSchema("BillDocumentId"),
  CheckId: idSchema("CheckId"),
  StaffSessionId: idSchema("StaffSessionId"),
  AccessLogId: idSchema("AccessLogId"),
  UploadId: idSchema("UploadId"),
  ContributorConsentId: idSchema("ContributorConsentId"),
  ExportId: idSchema("ExportId"),
  DocumentId: idSchema("DocumentId"),
  ChecklistId: idSchema("ChecklistId"),
} as const satisfies { [K in IdKind]: ReturnType<typeof idSchema<K>> };

/**
 * Money in whole paise for one field: a whole number, magnitude at most 100,000,000,000,
 * and not negative unless the money field policy marks the field signed
 * (BR2.1, BR2.2, BR2.3).
 */
export function paise(field: MoneyField) {
  const min = signOf(field) === "signed" ? -PAISE_BOUND : 0;
  return z.int().min(min).max(PAISE_BOUND);
}

/** An ISO 8601 calendar date, such as `2026-11-15` (BR2.6); defined in `contracts/shared/library/dates.ts` (CN-IU6). */
export { calendarDate };

/**
 * An ISO 8601 date-time in UTC with seconds, such as `2026-11-15T10:00:00Z`; offsets
 * other than `Z` are refused (BR2.6).
 */
export const instant = z.iso.datetime({ offset: false, local: false });

/** A bill line quantity: not money, not negative, at most 3 decimal places. */
export const quantity = z
  .number()
  .min(0)
  .max(1_000_000)
  .refine((value) => Math.abs(value * 1000 - Math.round(value * 1000)) < 1e-6, {
    message: "at most 3 decimal places",
  });

/** A fraction between 0 and 1, used for confidence, legibility and accuracy scores. */
export const fraction = z.number().min(0).max(1);

/** A short label or version string; never free text from a bill. */
export const versionLabel = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9._-]+$/);

/** Raw bytes (a page image, an upload chunk, a file handed over in the beta). */
export const bytes = z.custom<Uint8Array>((value) => value instanceof Uint8Array);

/** A lower-case hex SHA-256 digest. */
export const sha256Hex = z.string().regex(/^[0-9a-f]{64}$/);

/**
 * A closed-beta reference code as `acceptBetaOriginal` answers it (CN-41): 10 letters and digits.
 * document-intake keeps it on the file until family-ui confirms it showed it (BR8.5, W14).
 */
export const BetaReferenceCode = z.string().regex(/^[A-Za-z0-9]{10}$/);
/** The most reference codes one session can hold: 20 files and up to 60 one-page re-uploads. */
export const MAX_BETA_REFERENCE_CODES = 80;

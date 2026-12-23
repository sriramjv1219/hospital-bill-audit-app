import { z } from "zod";
import type { IdKind } from "@/contracts/types/ids";

/*
 * The ID kinds and their patterns, browser-safe (change note CN-IU6; internal-ui NFR Design R-15).
 * They moved here from `contracts/server/ids/kinds.ts` with no change of meaning; that file
 * re-exports every name. The per-kind zod schemas (`idSchema`, `ids`) stay server-only in
 * `contracts/server/schemas/primitives.ts`, built on this table. Only `StaffId` has a browser-safe
 * schema here, because the provenance `owner` field is checked in the browser too.
 */

/** How an ID kind is formed and where it may appear (entities.md, IdentifierKind). */
export interface IdKindDefinition {
  readonly prefix: string;
  readonly formation: "random" | "named";
  readonly inUrlPath: boolean;
  readonly sessionScoped: boolean;
}

/**
 * The 26 ID kinds with their prefixes (BR3.1). Random kinds carry 16 secure random bytes
 * (22 URL-safe base64 characters) after the prefix (BR3.2); `CheckId` is a named key.
 */
export const ID_KINDS = {
  SessionId: { prefix: "ses_", formation: "random", inUrlPath: false, sessionScoped: true },
  FileId: { prefix: "fil_", formation: "random", inUrlPath: true, sessionScoped: true },
  PageId: { prefix: "pag_", formation: "random", inUrlPath: false, sessionScoped: true },
  CaseId: { prefix: "cas_", formation: "random", inUrlPath: false, sessionScoped: true },
  LineId: { prefix: "lin_", formation: "random", inUrlPath: true, sessionScoped: true },
  CorrectionId: { prefix: "cor_", formation: "random", inUrlPath: false, sessionScoped: true },
  ExtractionId: { prefix: "ext_", formation: "random", inUrlPath: false, sessionScoped: true },
  JobId: { prefix: "job_", formation: "random", inUrlPath: false, sessionScoped: true },
  CheckRunId: { prefix: "crn_", formation: "random", inUrlPath: false, sessionScoped: true },
  FindingId: { prefix: "fnd_", formation: "random", inUrlPath: true, sessionScoped: true },
  ReportId: { prefix: "rep_", formation: "random", inUrlPath: false, sessionScoped: true },
  StaffId: { prefix: "stf_", formation: "random", inUrlPath: false, sessionScoped: false },
  TestBillId: { prefix: "tbl_", formation: "random", inUrlPath: true, sessionScoped: false },
  ChangeId: { prefix: "chg_", formation: "random", inUrlPath: true, sessionScoped: false },
  // inUrlPath true since change note CN-47: the test-set accuracy-run and promotion routes carry them.
  AccuracyRunId: { prefix: "arn_", formation: "random", inUrlPath: true, sessionScoped: false },
  PromotionId: { prefix: "prm_", formation: "random", inUrlPath: true, sessionScoped: false },
  BetaConsentId: { prefix: "bcn_", formation: "random", inUrlPath: false, sessionScoped: true },
  // Added by change note CN-8 with the bill model (bill-analysis Bolts 4 to 6).
  BillDocumentId: { prefix: "bdc_", formation: "random", inUrlPath: false, sessionScoped: true },
  CheckId: { prefix: "chk_", formation: "named", inUrlPath: true, sessionScoped: false },
  // Added by change note CN-13 with rules-access (U9, Bolt 11).
  StaffSessionId: { prefix: "sts_", formation: "random", inUrlPath: false, sessionScoped: false },
  AccessLogId: { prefix: "alg_", formation: "random", inUrlPath: false, sessionScoped: false },
  // Added by change note CN-47 with test-set-quality (U10, Bolt 24).
  UploadId: { prefix: "upl_", formation: "random", inUrlPath: true, sessionScoped: false },
  ContributorConsentId: {
    prefix: "ccn_",
    formation: "random",
    inUrlPath: false,
    sessionScoped: false,
  },
  ExportId: { prefix: "exp_", formation: "random", inUrlPath: true, sessionScoped: false },
  // Added by change note CN-DI3 with document-intake (U3, Bolt 27). The design named `chk_` for
  // ChecklistId, but `chk_` is CheckId's prefix and prefixes are unique, so it is `dcl_`.
  DocumentId: { prefix: "doc_", formation: "random", inUrlPath: false, sessionScoped: true },
  ChecklistId: { prefix: "dcl_", formation: "random", inUrlPath: false, sessionScoped: true },
} as const satisfies Record<IdKind, IdKindDefinition>;

/** All ID kinds, in table order. */
export const ID_KIND_NAMES = Object.keys(ID_KINDS) as IdKind[];

/** Number of URL-safe base64 characters after the prefix of a random ID (16 bytes). */
export const RANDOM_ID_LENGTH = 22;

/** The random part: exactly 22 URL-safe base64 characters (no padding). */
export const RANDOM_PART_PATTERN = "[A-Za-z0-9_-]{22}";

/** The named part of a `CheckId`: lower-case words joined by hyphens, at most 60 characters. */
export const NAMED_PART_PATTERN = "[a-z0-9]+(?:-[a-z0-9]+)*";
/** The longest named part of a `CheckId` (BR3.1). */
export const NAMED_PART_MAX = 60;

/** The full pattern an ID of this kind must match. */
export function idPattern(kind: IdKind): RegExp {
  const def = ID_KINDS[kind];
  const part = def.formation === "random" ? RANDOM_PART_PATTERN : NAMED_PART_PATTERN;
  return new RegExp(`^${def.prefix}${part}$`);
}

/**
 * A staff ID (`stf_` plus 22 URL-safe base64 characters), branded like the server's
 * `ids.StaffId`, which accepts and refuses exactly the same values.
 */
export const StaffId = z
  .string()
  .max(ID_KINDS.StaffId.prefix.length + RANDOM_ID_LENGTH)
  .regex(idPattern("StaffId"))
  .brand<"StaffId">();
/** A staff ID. */
export type StaffId = z.output<typeof StaffId>;

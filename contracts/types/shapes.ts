/**
 * Types of the shared shapes, derived from their zod schemas (TS-1): never written
 * separately, so the type and the runtime check cannot drift (NFR7.1).
 *
 * Client-safe: `import type` only, erased at build time (NFR7.6).
 */
import type { z } from "zod";
import type * as S from "@/contracts/server/schemas/shapes";
import type * as R from "@/contracts/server/schemas/requests";
import type * as RC from "@/contracts/server/schemas/reportContent";

/** Money in whole paise, INR; signed only where the money field policy allows (BR2.1, BR2.2). */
export type Paise = number;
/** An ISO 8601 calendar date such as `2026-11-15` (BR2.6). */
export type CalendarDate = string;
/** An ISO 8601 date-time in UTC such as `2026-11-15T10:00:00Z`; shown in IST only (BR2.6). */
export type Instant = string;

/** Type of the `Position` shape, derived from its schema in contracts/server/schemas/shapes.ts (NFR7.1). */
export type Position = z.output<typeof S.Position>;
/** Type of the `ReadValue` shape, derived from its schema in contracts/server/schemas/shapes.ts (NFR7.1). */
export type ReadValue = z.output<typeof S.ReadValue>;
/** Type of the `ReadLine` shape, derived from its schema in contracts/server/schemas/shapes.ts (NFR7.1). */
export type ReadLine = z.output<typeof S.ReadLine>;
/** Type of the `PageReading` shape, derived from its schema in contracts/server/schemas/shapes.ts (NFR7.1). */
export type PageReading = z.output<typeof S.PageReading>;
/** Type of the `CheckSetting` shape, derived from its schema in contracts/server/schemas/shapes.ts (NFR7.1). */
export type CheckSetting = z.output<typeof S.CheckSetting>;
/** Type of the `LabellingSettings` shape, derived from its schema in contracts/server/schemas/shapes.ts (NFR7.1). */
export type LabellingSettings = z.output<typeof S.LabellingSettings>;
/** Type of the `RuleSnapshot` shape, derived from its schema in contracts/server/schemas/shapes.ts (NFR7.1). */
export type RuleSnapshot = z.output<typeof S.RuleSnapshot>;
/** Type of the `EndingProgress` shape, derived from its schema in contracts/server/schemas/shapes.ts (NFR7.1). */
export type EndingProgress = z.output<typeof S.EndingProgress>;
/** Type of the `ClosedSessionMarker` shape, derived from its schema in contracts/server/schemas/shapes.ts (NFR7.1). */
export type ClosedSessionMarker = z.output<typeof S.ClosedSessionMarker>;
/** Type of the `AccuracyRunResult` shape, derived from its schema in contracts/server/schemas/shapes.ts (NFR7.1). */
export type AccuracyRunResult = z.output<typeof S.AccuracyRunResult>;
/** Type of the `Progress` shape, derived from its schema in contracts/server/schemas/shapes.ts (NFR7.1). */
export type Progress = z.output<typeof S.Progress>;
/** Type of the `DocumentType` shape, derived from its schema in contracts/server/schemas/shapes.ts (NFR7.1). */
export type DocumentType = z.output<typeof S.DocumentType>;
/** Type of the `ChecklistItemCode` shape, derived from its schema in contracts/server/schemas/shapes.ts (NFR7.1). */
export type ChecklistItemCode = z.output<typeof S.ChecklistItemCode>;
/** Type of the `Checklist` shape, derived from its schema in contracts/server/schemas/shapes.ts (NFR7.1). */
export type Checklist = z.output<typeof S.Checklist>;
/** Type of the `PagePrompt` shape (CN-DI2), derived from its schema in contracts/server/schemas/shapes.ts (NFR7.1). */
export type PagePrompt = z.output<typeof S.PagePrompt>;
/** Type of the `FirstLook` shape, derived from its schema in contracts/server/schemas/shapes.ts (NFR7.1). */
export type FirstLook = z.output<typeof S.FirstLook>;
/** Type of the `ConfidentValue` shape, derived from its schema in contracts/server/schemas/shapes.ts (NFR7.1). */
export type ConfidentValue = z.output<typeof S.ConfidentValue>;
/** Type of the `BillStage` shape, derived from its schema in contracts/server/schemas/shapes.ts (NFR7.1). */
export type BillStage = z.output<typeof S.BillStage>;
/** Type of the `AgeBand` shape, derived from its schema in contracts/server/schemas/shapes.ts (NFR7.1). */
export type AgeBand = z.output<typeof S.AgeBand>;
/** Type of the `CaseView` shape, derived from its schema in contracts/server/schemas/shapes.ts (NFR7.1). */
export type CaseView = z.output<typeof S.CaseView>;
/** Type of the `LineView` shape, derived from its schema in contracts/server/schemas/shapes.ts (NFR7.1). */
export type LineView = z.output<typeof S.LineView>;
/** Type of the `LineHeldField` shape (CN-FU8), derived from its schema in contracts/server/schemas/shapes.ts (NFR7.1). */
export type LineHeldField = z.output<typeof S.LineHeldField>;
/** Type of the `LinesView` shape, derived from its schema in contracts/server/schemas/shapes.ts (NFR7.1). */
export type LinesView = z.output<typeof S.LinesView>;
/** Type of the `ExtractionResult` shape, derived from its schema in contracts/server/schemas/shapes.ts (NFR7.1). */
export type ExtractionResult = z.output<typeof S.ExtractionResult>;
/** Type of the `LineRef` shape, derived from its schema in contracts/server/schemas/shapes.ts (NFR7.1). */
export type LineRef = z.output<typeof S.LineRef>;
/** Type of the `ReferenceUsed` shape, derived from its schema in contracts/server/schemas/shapes.ts (NFR7.1). */
export type ReferenceUsed = z.output<typeof S.ReferenceUsed>;
/** Type of the `CheckResult` shape, derived from its schema in contracts/server/schemas/shapes.ts (NFR7.1). */
export type CheckResult = z.output<typeof S.CheckResult>;
/** Type of the `CheckOutcome` shape, derived from its schema in contracts/server/schemas/shapes.ts (NFR7.1). */
export type CheckOutcome = z.output<typeof S.CheckOutcome>;
/** Type of the `ReportContent` shape, derived from its schema in contracts/server/schemas/reportContent.ts (CN-19). */
export type ReportContent = z.output<typeof RC.ReportContent>;
/** Type of the `ReportBillDetailsInput` shape (CN-19), derived from its schema. */
export type ReportBillDetailsInput = z.output<typeof RC.ReportBillDetailsInput>;
/** Type of the `BillDocumentRef` shape (CN-19), derived from its schema. */
export type BillDocumentRef = z.output<typeof RC.BillDocumentRef>;
/** Type of the `LineDigest` shape (CN-19), derived from its schema. */
export type LineDigest = z.output<typeof RC.LineDigest>;
/** Type of the `UnreadLineDigest` shape (CN-19), derived from its schema. */
export type UnreadLineDigest = z.output<typeof RC.UnreadLineDigest>;
/** Type of the `GeneratedLetter` shape (CN-19), derived from its schema. */
export type GeneratedLetter = z.output<typeof RC.GeneratedLetter>;
/** Type of the `LetterType` value (CN-19), derived from its schema. */
export type LetterType = z.output<typeof RC.LetterType>;
/** Type of the `Audience` shape (CN-19), derived from its schema. */
export type Audience = z.output<typeof RC.Audience>;
/** Type of the `WordingProblem` shape (CN-19), derived from its schema. */
export type WordingProblem = z.output<typeof RC.WordingProblem>;
/** Type of the `ConsentedFinding` shape (CN-19, BR14.2), derived from its schema. */
export type ConsentedFinding = z.output<typeof RC.ConsentedFinding>;
/** Type of the `Paragraph` shape (CN-19), derived from its schema. */
export type Paragraph = z.output<typeof RC.Paragraph>;
/** Type of the `RunPurpose` value (CN-19), derived from its schema. */
export type RunPurpose = z.output<typeof RC.RunPurpose>;
/** Type of a finding mark value (FR11.1), derived from its schema. */
export type FindingMarkValue = z.output<typeof RC.FindingMarkValue>;
/** Type of the `ConsentedClinicalSummary` shape (CN-30), derived from its schema (NFR7.1). */
export type ConsentedClinicalSummary = z.output<typeof S.ConsentedClinicalSummary>;
/** Type of the `GroupedRatings` shape (CN-28), derived from its schema (NFR7.1). */
export type GroupedRatings = z.output<typeof S.GroupedRatings>;
/** Type of the `RatingGroup` shape (CN-28), derived from its schema (NFR7.1). */
export type RatingGroup = z.output<typeof S.RatingGroup>;
/** Type of the `ConsistencyIssue` shape, derived from its schema in contracts/server/schemas/shapes.ts (NFR7.1). */
export type ConsistencyIssue = z.output<typeof S.ConsistencyIssue>;

/** Type of the `Relationship` request schema in contracts/server/schemas/requests.ts; strict, unknown fields refused (NFR7.1, NFR7.2). */
export type Relationship = z.output<typeof R.Relationship>;
/** Type of the `ConsentBody` request schema in contracts/server/schemas/requests.ts; strict, unknown fields refused (NFR7.1, NFR7.2). */
export type ConsentBody = z.output<typeof R.ConsentBody>;
/** Type of the `DeclarationBody` request schema in contracts/server/schemas/requests.ts; strict, unknown fields refused (NFR7.1, NFR7.2). */
export type DeclarationBody = z.output<typeof R.DeclarationBody>;
/** Type of the `StorageConsentBody` request schema in contracts/server/schemas/requests.ts; strict, unknown fields refused (NFR7.1, NFR7.2). */
export type StorageConsentBody = z.output<typeof R.StorageConsentBody>;
/** Type of the `BillStageBody` request schema in contracts/server/schemas/requests.ts; strict, unknown fields refused (NFR7.1, NFR7.2). */
export type BillStageBody = z.output<typeof R.BillStageBody>;
/** Type of the `AnnounceUploadBody` request schema in contracts/server/schemas/requests.ts; strict, unknown fields refused (NFR7.1, NFR7.2). */
export type AnnounceUploadBody = z.output<typeof R.AnnounceUploadBody>;
/** Type of the `PasswordBody` request schema in contracts/server/schemas/requests.ts; strict, unknown fields refused (NFR7.1, NFR7.2). */
export type PasswordBody = z.output<typeof R.PasswordBody>;
/** Type of the `DocumentTypeBody` request schema in contracts/server/schemas/requests.ts; strict, unknown fields refused (NFR7.1, NFR7.2). */
export type DocumentTypeBody = z.output<typeof R.DocumentTypeBody>;
/** Type of the `CaseConfirmationBody` request schema in contracts/server/schemas/requests.ts; strict, unknown fields refused (NFR7.1, NFR7.2). */
export type CaseConfirmationBody = z.output<typeof R.CaseConfirmationBody>;
/** Type of the `LineCorrectionBody` request schema in contracts/server/schemas/requests.ts; strict, unknown fields refused (NFR7.1, NFR7.2). */
export type LineCorrectionBody = z.output<typeof R.LineCorrectionBody>;
/** Type of the `MarkBody` request schema in contracts/server/schemas/requests.ts; strict, unknown fields refused (NFR7.1, NFR7.2). */
export type MarkBody = z.output<typeof R.MarkBody>;
/** Type of the `RatingBody` request schema in contracts/server/schemas/requests.ts; strict, unknown fields refused (NFR7.1, NFR7.2). */
export type RatingBody = z.output<typeof R.RatingBody>;
/** Type of the `PlanBody` request schema in contracts/server/schemas/requests.ts; strict, unknown fields refused (NFR7.1, NFR7.2). */
export type PlanBody = z.output<typeof R.PlanBody>;
/** Type of the `CheckStateBody` request schema in contracts/server/schemas/requests.ts; strict, unknown fields refused (NFR7.1, NFR7.2). */
export type CheckStateBody = z.output<typeof R.CheckStateBody>;
/** Type of the `PromotionBody` request schema in contracts/server/schemas/requests.ts; strict, unknown fields refused (NFR7.1, NFR7.2). */
export type PromotionBody = z.output<typeof R.PromotionBody>;

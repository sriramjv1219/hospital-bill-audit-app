/*
 * The test-set lists and limits the internal pages check in the browser, browser-safe (change note
 * CN-IU13; internal-ui code-generation Steps 31 to 39 and Q4). They are copies of the values in
 * `contracts/server/vocabulary/testSet.ts` and `contracts/server/schemas/operations.ts`, which are
 * server-only. The server copies are not changed (they are in the logic digest), so a drift test,
 * `tests/unit/contracts/shared/testSet.test.ts`, compares each value and each field list here with
 * the server schema, and a change on either side fails the automatic checks. The API stays the
 * authority; these values only save a round trip. Data only, no `zod`.
 */
import { idPattern } from "@/contracts/shared/library/ids";

/** The formats of a test bill. */
export const TEST_BILL_FORMATS = ["pdf", "photo"] as const;
/** A test bill's format. */
export type TestBillFormat = (typeof TEST_BILL_FORMATS)[number];

/** Capture quality: `digital` for a PDF bill, `good` or `poor` for a photo. */
export const CAPTURE_QUALITIES = ["digital", "good", "poor"] as const;
/** A capture quality. */
export type CaptureQuality = (typeof CAPTURE_QUALITIES)[number];

/** True when the capture quality fits the format. */
export function qualityFitsFormat(format: TestBillFormat, quality: CaptureQuality): boolean {
  return format === "pdf" ? quality === "digital" : quality === "good" || quality === "poor";
}

/** The register-only bill types (test-set-quality BR1.4). */
export const BILL_TYPES = ["itemised", "summary", "interim", "final"] as const;
/** A bill type. */
export type BillType = (typeof BILL_TYPES)[number];

/** The sources of a test bill; `beta` arrives only through the hand-over. */
export const TEST_BILL_SOURCES = ["consented", "synthetic", "beta"] as const;
/** A test bill's source. */
export type TestBillSource = (typeof TEST_BILL_SOURCES)[number];

/** The states of a test bill. */
export const TEST_BILL_STATES = [
  "awaiting-redaction",
  "awaiting-check",
  "in-set",
  "withdrawn",
] as const;
/** A test bill's state. */
export type TestBillState = (typeof TEST_BILL_STATES)[number];

/** A coverage label: lower-case words joined by hyphens, at most 64 characters. */
export const COVERAGE_LABEL_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** The seven coverage attributes, in the order the form shows them (`TestBillCoverage`). */
export const COVERAGE_FIELDS = [
  "documentFormat",
  "captureQuality",
  "indianState",
  "hospitalType",
  "procedureType",
  "billType",
  "hasDischargeSummary",
] as const;
/** A coverage attribute. */
export type CoverageField = (typeof COVERAGE_FIELDS)[number];

/** The coverage attributes typed as a coverage label. */
export const COVERAGE_LABEL_FIELDS = ["indianState", "hospitalType", "procedureType"] as const;

/** The consent kind of a new written consent (`NewConsentInput.consentKind`). */
export const CONSENT_KIND = "personal-network-written";

/** The fields of a new consent (`NewConsentInput`). */
export const NEW_CONSENT_FIELDS = [
  "consentKind",
  "givenOn",
  "referenceCode",
  "collectedBy",
] as const;

/** A consent reference code: 6 to 16 letters and digits (`ReferenceCode`). */
export const REFERENCE_CODE_PATTERN = /^[A-Za-z0-9]{6,16}$/;

/** A test-bill ID. */
export const TEST_BILL_ID_PATTERN = idPattern("TestBillId");

/** A contributor consent ID. */
export const CONSENT_ID_PATTERN = idPattern("ContributorConsentId");

/** A check ID (an issue label names one). */
export const CHECK_ID_PATTERN = idPattern("CheckId");

/** A SHA-256 written as 64 lower-case hex characters (`AnswerKeyInput.fingerprint`). */
export const SHA256_PATTERN = /^[0-9a-f]{64}$/;

/** A generator version label: 1 to 64 letters, digits, dots, underscores and hyphens. */
export const VERSION_LABEL_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;

/** The notice every synthetic test-set manifest carries. */
export const SYNTHETIC_NOTICE = "SYNTHETIC - NOT REAL DATA - made up for software tests";

/** The fields of a synthetic set file: the generator's manifest and one entry per bill. */
export const SYNTHETIC_SET_FIELDS = ["manifest", "bills"] as const;
/** The fields of the manifest (`RegisterSyntheticSetInput.manifest`). */
export const SYNTHETIC_MANIFEST_FIELDS = ["schemaVersion", "notice", "testBillIds"] as const;
/** The fields of one bill of a synthetic set (`SyntheticSetBill`). */
export const SYNTHETIC_BILL_FIELDS = ["testBillId", "coverage", "answerKey"] as const;
/** The most bills one synthetic set file registers. */
export const MAX_SYNTHETIC_SET_BILLS = 2000;

/** One upload chunk: 4 MiB (D-CD16). */
export const CHUNK_SIZE = 4_194_304;
/** The most pages a test bill may have. */
export const MAX_TEST_BILL_PAGES = 60;
/** The largest page file. */
export const MAX_TEST_PAGE_BYTES = 25_000_000;

/** The largest label draft: 2 MiB of JSON, measured as UTF-8 bytes. */
export const LABEL_DRAFT_MAX_BYTES = 2_097_152;

/** The label envelope's fields (`LabelEnvelope`), in the form's order. */
export const LABEL_ENVELOPE_FIELDS = [
  "schemaVersion",
  "labelledBill",
  "pageLines",
  "issueLabels",
] as const;
/** The label envelope versions the pages write. */
export const LABEL_ENVELOPE_VERSION = 1;
/** The fields of one page of page lines (`PageLinesInput`). */
export const PAGE_LINES_FIELDS = ["pageNumber", "lines"] as const;
/** The fields of one page line. */
export const PAGE_LINE_FIELDS = ["cells", "features"] as const;
/** The fields of one cell (`PageLineCell`). */
export const CELL_FIELDS = ["field", "text"] as const;
/** The fields of one issue label (`IssueLabelInput`). */
export const ISSUE_LABEL_FIELDS = ["checkId", "lines"] as const;
/** The fields of a line position (`LinePosition`). */
export const LINE_POSITION_FIELDS = ["page", "line"] as const;

/** The Indian bill features a page line can carry. */
export const BILL_FEATURES = [
  "lakh-crore-grouping",
  "table-across-pages",
  "handwritten-note",
  "drug-line",
] as const;
/** A page-line feature tag. */
export type BillFeature = (typeof BILL_FEATURES)[number];

/** A cell field name of a page line. */
export const CELL_FIELD_PATTERN = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
/** The most characters of one cell's text. */
export const CELL_TEXT_MAX = 2000;
/** The most cells of one page line. */
export const MAX_LINE_CELLS = 64;
/** The most lines of one page. */
export const MAX_PAGE_LINES = 2000;
/** The most issue labels of one label (one per check). */
export const MAX_ISSUE_LABELS = 64;

/** How a difference is settled (`SettlementInput.resolution`). */
export const SETTLEMENT_RESOLUTIONS = ["first-label", "second-label", "new-value"] as const;
/** A settlement's resolution. */
export type SettlementResolution = (typeof SETTLEMENT_RESOLUTIONS)[number];
/** The fields of one settlement (`SettlementInput`). */
export const SETTLEMENT_FIELDS = [
  "differenceKey",
  "resolution",
  "value",
  "reason",
  "publicSourceRef",
] as const;
/** The longest settlement reason, and the overall reconciliation reason. */
export const SETTLEMENT_REASON_MAX = 2000;
/** The longest new value of a settlement. */
export const SETTLEMENT_VALUE_MAX = 20_000;
/** The longest public source of a settlement. */
export const PUBLIC_SOURCE_MAX = 500;

/** The outcomes of the identifier check (`IdentifierCheckInput.outcome`). */
export const IDENTIFIER_CHECK_OUTCOMES = ["no-identifier", "identifier-found"] as const;

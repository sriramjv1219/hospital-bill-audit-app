// Small, valid, made-up examples of the accuracy-runner's files for the schema tests. Every value
// is invented for software tests; no real or redacted bill is used (team.md Testing Posture).
import { SYNTHETIC_NOTICE } from "@/units/accuracy-runner/shared/manifest";

export const BILL_A = "tbl_AAAAAAAAAAAAAAAAAAAAAA";
export const BILL_B = "tbl_BBBBBBBBBBBBBBBBBBBBBB";
export const BILL_C = "tbl_CCCCCCCCCCCCCCCCCCCCCC";
export const LINE_1 = "lin_1111111111111111111111";
export const LINE_2 = "lin_2222222222222222222222";
export const SHA = "a".repeat(64);
export const COMMIT = "0123456789abcdef0123456789abcdef01234567";

export const manifest = (ids: string[] = [BILL_A, BILL_B]) => ({
  schemaVersion: 1,
  notice: SYNTHETIC_NOTICE,
  testBillIds: ids,
});

export const inputs = () => ({
  schemaVersion: 1,
  generatorVersion: "accuracy-gen-1",
  testBillId: BILL_A,
  seed: 7,
  template: "general-ward",
  format: "pdf",
  captureQuality: "digital",
  coverage: { state: "karnataka", hospitalType: "private", procedure: "fever-care" },
  bill: {
    billNumber: "SYN-A-0001",
    admissionDate: "2026-11-01",
    dischargeDate: "2026-11-04",
    grossTotalPaise: 750_000,
  },
  pages: [
    {
      lines: [
        {
          code: "RM001",
          description: "Room charges, general ward (synthetic)",
          category: "Room & Boarding",
          quantity: 3,
          ratePaise: 250_000,
          netPaise: 750_000,
          serviceDate: "2026-11-01",
        },
      ],
    },
  ],
  plantedIssues: [{ checkId: "chk_cal-01", lines: [{ page: 1, line: 1 }] }],
});

export const answerKey = () => ({
  schemaVersion: 1,
  testBillId: BILL_A,
  pages: [
    {
      pageNumber: 1,
      file: "pages/page-01.pdf",
      lines: [
        {
          cells: [
            { field: "code", text: "RM001" },
            { field: "net", text: "7,500.00" },
          ],
          features: ["drug-line"],
        },
      ],
    },
  ],
});

export const coverage = () => ({
  schemaVersion: 1,
  testBillId: BILL_A,
  state: "karnataka",
  hospitalType: "private",
  procedure: "fever-care",
  format: "pdf",
  captureQuality: "digital",
});

export const labelledFile = () => ({
  schemaVersion: 1,
  testBillId: BILL_A,
  labelledBill: { schemaVersion: 1, testBillId: BILL_A },
  issueLabels: [{ checkId: "chk_cal-01", lineIds: [LINE_1] }],
});

const feature = { correct: 0, total: 0, fraction: 0, measured: false };

export const runLog = () => ({
  schemaVersion: 1,
  runId: "run-1",
  startedAt: "2026-12-01T10:00:00Z",
  endedAt: "2026-12-01T10:05:00Z",
  commit: COMMIT,
  imageId: "sha256:abc",
  clean: true,
  manifest: { sha256: SHA, billsListed: 2 },
  reader: {
    readerName: "recorded-output",
    readerVersion: "1",
    promptOrModelVersion: "1",
    modelChecksums: { "tesseract.js/package.json": SHA },
  },
  serviceApproved: false,
  rules: { ruleLibraryVersion: "fixture-1", referenceDataVersions: { "nppa-ceilings": "1" } },
  checkLogicDigest: SHA,
  generatorVersion: "accuracy-gen-1",
  counts: { listed: 2, admitted: 2, scored: 2, refused: 0, failed: 0, macFilesSkipped: 0 },
  reasons: {},
  bills: [
    { testBillId: BILL_A, outcome: "scored", extraLines: 0, macFilesSkipped: 0 },
    {
      testBillId: BILL_B,
      outcome: "refused",
      reason: "bad-file",
      path: "pages[0].lines[2]",
      extraLines: 0,
      macFilesSkipped: 1,
    },
  ],
  notMeasured: ["lineAccuracyPhoto", "feature:handwritten-note"],
  features: {
    "lakh-crore-grouping": feature,
    "table-across-pages": feature,
    "handwritten-note": feature,
    "drug-line": { correct: 3, total: 4, fraction: 0.75, measured: true },
  },
  timing: { totalMs: 10, regenerationMs: 4, readingMs: 5, pagesRead: 2, pagesPerMinute: 12 },
  readerReplacements: 0,
  fingerprint: SHA,
  complete: true,
});

export const detailReport = () => ({
  schemaVersion: 1,
  runId: "run-1",
  bills: [
    {
      testBillId: BILL_A,
      missedLines: [{ page: 1, cells: [{ field: "net", text: "7,500.00" }] }],
      extraLines: [],
      wrongFindings: [{ checkId: "chk_dup-01", lineIds: [LINE_2] }],
      missedIssues: [],
    },
  ],
});

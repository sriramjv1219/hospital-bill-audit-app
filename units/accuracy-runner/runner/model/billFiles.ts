import "server-only";
import { z } from "zod";
import { RunChecksOnLabelledInput } from "@/contracts/server/schemas/operations";
import {
  BILL_FORMATS,
  CAPTURE_QUALITIES,
  CalendarDate,
  Cell,
  CheckId,
  CoverageLabel,
  FEATURES,
  LineId,
  TestBillId,
  VersionLabel,
  qualityFitsFormat,
} from "@/units/accuracy-runner/runner/model/common";

/*
 * The strict schemas of the files of one synthetic bill (security-design.md section 2.1; plan
 * Step 3; TS-4). Every schema refuses an unknown field and an unknown version at every level
 * (NFR7.3). The synthetic generator writes every one of these files; the proof regenerates them
 * byte for byte before any of them is trusted (section 2.2).
 */

/** The file names of a bill folder, besides its pages (section 2.1). */
export const BILL_FILES = {
  inputs: "generator-inputs.json",
  answerKey: "answer-key.json",
  labelledBill: "labelled-bill.json",
  coverage: "coverage.json",
} as const;

/** The folder of a bill's pages, and the form of a page's name. */
export const PAGES_DIR = "pages";
/** The only page names a bill folder may hold: `pages/page-NN.pdf` or `.png` (security-design.md section 2.2). */
export const PAGE_FILE_PATTERN = /^pages\/page-\d{2}\.(pdf|png)$/;

const money = z.int().min(0).max(100_000_000_000);

/** One line of a bill as the generator prints it (`generator-inputs.json`). */
export const InputLine = z.strictObject({
  code: z.string().regex(/^[A-Z]{2}\d{3}$/),
  description: z.string().min(1).max(200),
  category: z.string().min(1).max(64),
  quantity: z.int().min(1).max(9999),
  ratePaise: money,
  netPaise: money,
  serviceDate: CalendarDate,
});
/** One generator input line, with money in whole paise (security-design.md section 2.1). */
export type InputLine = z.output<typeof InputLine>;

/** A planted issue: the check whose issue it is, and the lines it is on (none for a whole-bill issue). */
export const PlantedIssue = z.strictObject({
  checkId: CheckId,
  lines: z.array(z.strictObject({ page: z.int().min(1), line: z.int().min(1) })).max(100),
});
/** One planted issue of the generator inputs (TS-4). */
export type PlantedIssue = z.output<typeof PlantedIssue>;

/** Photo settings: how askew and how noisy the photographed page is. */
export const CaptureSettings = z.strictObject({
  skewDegrees: z.number().min(-10).max(10),
  specks: z.number().min(0).max(1),
  dropout: z.number().min(0).max(1),
});

/**
 * `generator-inputs.json`: the generator version and every input that decides the bill (section
 * 2.1). It fully decides every byte of every other file of the bill.
 */
export const GeneratorInputs = z
  .strictObject({
    schemaVersion: z.literal(1),
    generatorVersion: VersionLabel,
    testBillId: TestBillId,
    seed: z.int().min(0).max(4_294_967_295),
    template: CoverageLabel,
    format: z.enum(BILL_FORMATS),
    captureQuality: z.enum(CAPTURE_QUALITIES),
    capture: CaptureSettings.optional(),
    coverage: z.strictObject({
      state: CoverageLabel,
      hospitalType: CoverageLabel,
      procedure: CoverageLabel,
    }),
    bill: z.strictObject({
      billNumber: z.string().regex(/^SYN-[A-Z0-9-]{1,40}$/),
      admissionDate: CalendarDate,
      dischargeDate: CalendarDate,
      grossTotalPaise: money,
      balanceDuePaise: money.optional(),
    }),
    pages: z
      .array(z.strictObject({ lines: z.array(InputLine).max(60) }))
      .min(1)
      .max(20),
    plantedIssues: z.array(PlantedIssue).max(64),
  })
  .superRefine((inputs, ctx) => {
    if (!qualityFitsFormat(inputs.format, inputs.captureQuality)) {
      ctx.addIssue({ code: "custom", path: ["captureQuality"], message: "quality and format" });
    }
    if ((inputs.format === "photo") !== (inputs.capture !== undefined)) {
      ctx.addIssue({ code: "custom", path: ["capture"], message: "photo settings for photos" });
    }
  });
/** `generator-inputs.json`: everything the synthetic proof regenerates the bill from (NFR7.3; section 2.2). */
export type GeneratorInputs = z.output<typeof GeneratorInputs>;

/** `answer-key.json`: the expected lines and cells, page by page, with a feature tag per line. */
export const AnswerKeyFile = z.strictObject({
  schemaVersion: z.literal(1),
  testBillId: TestBillId,
  pages: z
    .array(
      z.strictObject({
        pageNumber: z.int().min(1).max(1000),
        file: z.string().regex(PAGE_FILE_PATTERN),
        lines: z
          .array(
            z.strictObject({
              cells: z.array(Cell).max(64),
              features: z.array(z.enum(FEATURES)).max(FEATURES.length),
            }),
          )
          .max(2000),
      }),
    )
    .min(1)
    .max(1000),
});
/** `answer-key.json`, checked (NFR4.2). */
export type AnswerKeyFile = z.output<typeof AnswerKeyFile>;

/** `coverage.json`: the bill's coverage labels; capture quality fits the format (section 2.1). */
export const CoverageFile = z
  .strictObject({
    schemaVersion: z.literal(1),
    testBillId: TestBillId,
    state: CoverageLabel,
    hospitalType: CoverageLabel,
    procedure: CoverageLabel,
    format: z.enum(BILL_FORMATS),
    captureQuality: z.enum(CAPTURE_QUALITIES),
  })
  .superRefine((coverage, ctx) => {
    if (!qualityFitsFormat(coverage.format, coverage.captureQuality)) {
      ctx.addIssue({ code: "custom", path: ["captureQuality"], message: "quality and format" });
    }
  });
/** `coverage.json`, checked (NFR4.3; section 2.1). */
export type CoverageFile = z.output<typeof CoverageFile>;

/** One issue label of a bill: its check, and the lines labelled with it (none for a whole-bill issue). */
export const IssueLabel = z.strictObject({
  checkId: CheckId,
  lineIds: z.array(LineId).max(20_000),
});
/** One issue label of `labelled-bill.json` (section 2.1). */
export type IssueLabel = z.output<typeof IssueLabel>;

/**
 * `labelled-bill.json`: the LabelledBill (bill-analysis's shape, taken through the contracts
 * operation schema of `runChecksOnLabelled`, C10; the strict LabelledBill check runs inside that
 * operation) with the bill's planted issue labels beside it (NFR4.2, NFR4.3).
 */
export const LabelledBillFile = z
  .strictObject({
    schemaVersion: z.literal(1),
    testBillId: TestBillId,
    labelledBill: RunChecksOnLabelledInput.shape.labelledBill,
    issueLabels: z.array(IssueLabel).max(64),
  })
  .superRefine((file, ctx) => {
    if (file.labelledBill.testBillId !== file.testBillId) {
      ctx.addIssue({ code: "custom", path: ["labelledBill", "testBillId"], message: "same bill" });
    }
    const checks = file.issueLabels.map((l) => l.checkId);
    if (new Set(checks).size !== checks.length) {
      ctx.addIssue({ code: "custom", path: ["issueLabels"], message: "one label per check" });
    }
  });
/** `labelled-bill.json`, checked: one label per check (section 2.1; Q9 A). */
export type LabelledBillFile = z.output<typeof LabelledBillFile>;

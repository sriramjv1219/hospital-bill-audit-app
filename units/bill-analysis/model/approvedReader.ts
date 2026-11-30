import "server-only";
import { z } from "zod";
import { calendarDate, sha256Hex, versionLabel } from "@/contracts/server/schemas/primitives";

/**
 * The reader tiers (security-design.md section 1): code test suites, the reader test
 * environment, production on synthetic bills, and production on real bills.
 */
export const READER_TIERS = [
  "code-tests",
  "reader-test",
  "production-synthetic",
  "production-real",
] as const;
/** A reader tier. */
export type ReaderTier = (typeof READER_TIERS)[number];

/** Kinds of reader: run by us, a paid service, or the recorded-output adapter of the code tests. */
export const READER_KINDS = ["self-hosted", "paid", "recorded"] as const;

const term = z.string().min(1).max(200);

/** An accuracy run on real bills for one exact reader version (NFR4.1, TS-8). */
export const AccuracyRecord = z.strictObject({
  runId: z.string().min(1).max(64),
  readerVersion: versionLabel,
  modelChecksumSet: sha256Hex,
  recordedOn: calendarDate,
});

const base = {
  name: versionLabel,
  version: versionLabel,
  tiers: z.array(z.enum(READER_TIERS)).min(1),
};

/** A reader on the approved list (security-design.md section 1; NFR19.1, TS-6). */
export const ApprovedReaderEntry = z.discriminatedUnion("kind", [
  z.strictObject({
    ...base,
    kind: z.literal("self-hosted"),
    accuracyRecords: z.array(AccuracyRecord).default([]),
  }),
  z.strictObject({
    ...base,
    kind: z.literal("paid"),
    agreementReference: term,
    noTrainingTerm: term,
    zeroRetentionTerm: term,
    region: z.string().min(1).max(64),
    accuracyRecords: z.array(AccuracyRecord).default([]),
  }),
  z.strictObject({ ...base, kind: z.literal("recorded") }),
]);

/** The approved-reader list file (`reading/approved-readers.json`). */
export const ApprovedReaderList = z
  .strictObject({
    schemaVersion: z.literal(1),
    /** The founder's data-residency decision date, `null` until it is made (NFR9.1). */
    residencyDecidedOn: calendarDate.nullable(),
    readers: z.array(ApprovedReaderEntry).min(1),
  })
  .superRefine((list, ctx) => {
    const seen = new Set<string>();
    for (const reader of list.readers) {
      if (seen.has(reader.name)) ctx.addIssue({ code: "custom", message: "reader listed twice" });
      seen.add(reader.name);
      if (reader.kind === "recorded" && reader.tiers.some((tier) => tier !== "code-tests")) {
        ctx.addIssue({ code: "custom", message: "the recorded reader is for code tests only" });
      }
    }
  });

/** One approved-reader entry. */
export type ApprovedReaderEntry = z.output<typeof ApprovedReaderEntry>;
/** The approved-reader list. */
export type ApprovedReaderList = z.output<typeof ApprovedReaderList>;

// family-ui code generation Step 14 (NFR7.10; BR7.1; FD R-14; security design section 6): the
// guard-equals-schema test. For every family route a screen reads, a synthetic answer that the
// route's documented server schema accepts must pass its guard, and broken answers must fail it.
// Every enum a screen branches on equals the server schema's options, and a synthetic extra value
// fails. The server schemas are imported here only, for the test (never by units/family-ui/).
import { z } from "zod";
import { FAMILY_API } from "@/contracts/standins/familyApi";
import {
  CHECKLIST_ITEM_CODES,
  DOCUMENT_TYPES,
  LINE_HELD_FIELDS,
  PAGE_PROMPT_KINDS,
} from "@/contracts/server/schemas/shapes";
import * as Shapes from "@/contracts/server/schemas/shapes";
import { UPLOAD_STATES } from "@/contracts/server/schemas/operations";
import {
  FindingMarkValue,
  FindingView,
  LETTER_TYPES,
  PartState,
  RUN_PURPOSES,
} from "@/contracts/server/schemas/reportContent";
import { s1Gloves } from "@/tests/fixtures/synthetic/findings-report/scenarios";
import { runScenario } from "@/tests/unit/findings-report/build/runBuild";
import * as G from "@/units/family-ui/api/guards";

type Json = Record<string, unknown>;
const clone = <T>(v: T): T => structuredClone(v);
const without = (v: Json, key: string): Json => {
  const copy = { ...v };
  delete copy[key];
  return copy;
};

function schemaOf(path: string, method: string): z.ZodType {
  const route = (
    FAMILY_API as unknown as Record<
      string,
      Record<string, { doc: { success: { schema?: z.ZodType } } }>
    >
  )[path]![method]!;
  const schema = route.doc.success.schema;
  if (!schema) throw new Error(`${method} ${path} documents no success schema`);
  return schema;
}

const SHA = "a".repeat(64);
const FILE_ID = `fil_${"A".repeat(22)}`;
const LINE_ID = `lin_${"B".repeat(22)}`;
const DOC_ID = `doc_${"C".repeat(22)}`;

const PROGRESS = {
  jobState: "running",
  steps: [
    { step: "read", state: "done" },
    { step: "bill-model", state: "running" },
    { step: "checks", state: "pending" },
    { step: "findings", state: "pending" },
    { step: "report", state: "pending" },
  ],
  reportReady: false,
  tooLong: false,
  firstLookReady: false,
  failedPages: 0,
};

const LISTING = {
  files: [
    {
      fileId: FILE_ID,
      uploadState: "complete",
      receivedBytes: 10,
      sizeBytes: 10,
      sha256: SHA,
      documentType: "final-bill",
      typeSource: "printed-title",
      pageCount: 1,
      passwordProtected: false,
    },
  ],
};

const CHECKLIST = {
  billStage: "at-discharge",
  present: ["final-bill"],
  missing: ["itemised-bill"],
  optional: ["discharge-summary"],
  pagePrompts: [{ documentId: DOC_ID, fileId: FILE_ID, prompt: "unreadable", pageNumber: 2 }],
};

const CASE = {
  hospitalName: { value: "Sample Care Hospital (synthetic)", confidence: 0.98, confirmed: false },
  admissionDate: { value: "2026-11-01", confidence: 0.98, confirmed: true },
  billStage: "at-discharge",
  billStageMismatch: false,
  detailsConfirmed: false,
};

const LINES = {
  lines: [
    {
      lineId: LINE_ID,
      sourcePage: 1,
      originalDescription: "Synthetic room charge",
      matchStatus: "unmatched",
      category: "Other",
      lineKind: "charge",
      netAmount: { value: "1840.00", confidence: 0.4, confirmed: false },
      confirmed: false,
      toConfirm: true,
      correctedByUser: false,
      heldBy: [{ field: "netAmount", needsValue: false }],
    },
  ],
  unreadLines: [{ sourcePage: 2, reason: "Not in English" }],
  toConfirm: [LINE_ID],
};

const FIRST_LOOK = { count: 2, topics: ["Room days", "A drug price"], largestCategories: [] };

const LETTER = {
  letterType: "billing-query-list",
  title: "Questions about my bill",
  body: "Synthetic body.",
  disclaimer: "Information only.",
  text: "Questions about my bill\n\nSynthetic body.\n\nInformation only.",
  contentVersion: "text-test",
};

let REPORT: Json;
beforeAll(async () => {
  REPORT = (await runScenario(s1Gloves())).content as unknown as Json;
});

interface Case {
  readonly route: readonly [string, string];
  readonly guard: (v: unknown) => boolean;
  readonly good: () => unknown;
  readonly broken: readonly [string, (v: Json) => unknown][];
}

const CASES: Record<string, Case> = {
  isProgress: {
    route: ["/progress", "GET"],
    guard: G.isProgress,
    good: () => PROGRESS,
    broken: [
      ["an unknown job state", (v) => ({ ...v, jobState: "paused" })],
      ["reportReady missing", (v) => without(v, "reportReady")],
      [
        "a step in an unknown state",
        (v) => ({ ...v, steps: [{ step: "read", state: "skipped" }] }),
      ],
      ["failedPages not whole", (v) => ({ ...v, failedPages: 1.5 })],
    ],
  },
  isFileListing: {
    route: ["/uploads", "GET"],
    guard: G.isFileListing,
    good: () => LISTING,
    broken: [
      [
        "an unknown upload state",
        (v) => ({ files: [{ ...(v.files as Json[])[0], uploadState: "lost" }] }),
      ],
      ["no fileId", (v) => ({ files: [{ ...(v.files as Json[])[0], fileId: 7 }] })],
      ["files not a list", () => ({ files: {} })],
      ["no size", (v) => ({ files: [without((v.files as Json[])[0]!, "sizeBytes")] })],
      ["pages not whole", (v) => ({ files: [{ ...(v.files as Json[])[0], pageCount: 1.5 }] })],
      ["no document type", (v) => ({ files: [without((v.files as Json[])[0]!, "documentType")] })],
    ],
  },
  isAnnounced: {
    route: ["/uploads", "POST"],
    guard: G.isAnnounced,
    good: () => ({ fileId: FILE_ID, chunkSize: 4_194_304 }),
    broken: [
      ["no file ID", () => ({ chunkSize: 4_194_304 })],
      ["a zero chunk size", (v) => ({ ...v, chunkSize: 0 })],
    ],
  },
  isChecklist: {
    route: ["/checklist", "GET"],
    guard: G.isChecklist,
    good: () => CHECKLIST,
    broken: [
      [
        "an unknown prompt",
        (v) => ({ ...v, pagePrompts: [{ documentId: DOC_ID, prompt: "torn" }] }),
      ],
      ["an unknown stay answer", (v) => ({ ...v, billStage: "tomorrow" })],
      ["missing not a list", (v) => ({ ...v, missing: "itemised-bill" })],
    ],
  },
  isCaseView: {
    route: ["/case", "GET"],
    guard: G.isCaseView,
    good: () => CASE,
    broken: [
      ["no mismatch flag", (v) => without(v, "billStageMismatch")],
      ["an unknown stay answer", (v) => ({ ...v, billStage: "later" })],
      ["a field with no value", (v) => ({ ...v, hospitalName: { confidence: 1 } })],
    ],
  },
  isLinesView: {
    route: ["/lines", "GET"],
    guard: G.isLinesView,
    good: () => LINES,
    broken: [
      [
        "an unknown held field",
        (v) => ({
          ...v,
          lines: [{ ...(v.lines as Json[])[0], heldBy: [{ field: "colour", needsValue: false }] }],
        }),
      ],
      [
        "toConfirm not a boolean",
        (v) => ({ ...v, lines: [{ ...(v.lines as Json[])[0], toConfirm: "yes" }] }),
      ],
      ["no toConfirm list", (v) => without(v, "toConfirm")],
    ],
  },
  isFirstLook: {
    route: ["/first-look", "GET"],
    guard: G.isFirstLook,
    good: () => FIRST_LOOK,
    broken: [
      ["a negative count", (v) => ({ ...v, count: -1 })],
      ["topics not text", (v) => ({ ...v, topics: [1] })],
    ],
  },
  isGeneratedLetter: {
    route: ["/letters/{letterType}", "GET"],
    guard: G.isGeneratedLetter,
    good: () => LETTER,
    broken: [
      ["an unknown letter type", (v) => ({ ...v, letterType: "court-notice" })],
      ["no body", (v) => without(v, "body")],
    ],
  },
  isReportContent: {
    route: ["/report", "GET"],
    guard: G.isReportContent,
    good: () => REPORT,
    broken: [
      ["revision 0", (v) => ({ ...v, revision: 0 })],
      ["an unknown purpose", (v) => ({ ...v, purpose: "preview" })],
      [
        "a part in an unknown state",
        (v) => ({ ...v, summary: { ...(v.summary as Json), state: "loading" } }),
      ],
      ["a part missing", (v) => without(v, "checks")],
      [
        "a finding of an unknown class",
        (v) => {
          const c = clone(v) as { findingsByCategory: { groups: { findings: Json[] }[] } };
          c.findingsByCategory.groups[0]!.findings[0]!.classText = "Maybe";
          return c;
        },
      ],
      [
        "a finding with an unknown mark",
        (v) => {
          const c = clone(v) as { findingsByCategory: { groups: { findings: Json[] }[] } };
          c.findingsByCategory.groups[0]!.findings[0]!.mark = "later";
          return c;
        },
      ],
    ],
  },
  isIdleStatus: {
    route: ["/session/status", "GET"],
    guard: G.isIdleStatus,
    good: () => ({ idleSeconds: 1380, warn: true, paused: false }),
    broken: [
      ["idle seconds not whole", (v) => ({ ...v, idleSeconds: 12.5 })],
      ["no pause flag", (v) => without(v, "paused")],
    ],
  },
  isStartedResponse: {
    route: ["/session", "POST"],
    guard: G.isStartedResponse,
    good: () => ({ previousDeleted: true }),
    broken: [
      ["an extra field", (v) => ({ ...v, sessionId: "ses_x" })],
      ["previousDeleted not a boolean", () => ({ previousDeleted: "yes" })],
      ["an empty object", () => ({})],
    ],
  },
  isEndedResponse: {
    route: ["/session/finish", "POST"],
    guard: G.isEndedResponse,
    good: () => ({ deleted: false }),
    broken: [
      ["an extra field", (v) => ({ ...v, extra: 1 })],
      ["deleted missing", () => ({})],
    ],
  },
  isReferenceCodes: {
    route: ["/beta/reference-codes", "GET"],
    guard: G.isReferenceCodes,
    good: () => ({ referenceCodes: ["ABCDE12345"] }),
    broken: [["codes not text", () => ({ referenceCodes: [12] })]],
  },
};

describe("each guard against its route's server schema", () => {
  it.each(Object.entries(CASES).map(([name, c]) => [name, c] as const))(
    "%s accepts an answer the server schema accepts",
    (_name, c) => {
      const answer = c.good();
      expect(schemaOf(...c.route).safeParse(answer).success).toBe(true);
      expect(c.guard(answer)).toBe(true);
    },
  );

  const broken = Object.entries(CASES).flatMap(([name, c]) =>
    c.broken.map(([label, change]) => [`${name}: ${label}`, c, change] as const),
  );
  it.each(broken)("%s fails the guard and the schema", (_label, c, change) => {
    const answer = change(clone(c.good()) as Json);
    expect(schemaOf(...c.route).safeParse(answer).success).toBe(false);
    expect(c.guard(answer)).toBe(false);
  });

  it.each([[null], [undefined], ["text"], [[]], [42]])("every guard refuses %p", (value) => {
    for (const [name, c] of Object.entries(CASES)) {
      if (name === "isStartedResponse" && value === undefined) continue;
      expect({ name, ok: c.guard(value) }).toEqual({ name, ok: false });
    }
  });

  it("accepts an empty start answer (200 kept a live session, 201 with no replacement)", () => {
    expect(G.isStartedResponse(undefined)).toBe(true);
  });

  it("uses a report built by findings-report from the synthetic gloves scenario, with findings", () => {
    const groups = (REPORT.findingsByCategory as { groups: { findings: unknown[] }[] }).groups;
    expect(groups.flatMap((g) => g.findings).length).toBeGreaterThan(0);
  });

  it("checks the error body", () => {
    expect(G.isErrorBody({ code: "NOT_FOUND", message: "We could not find that item." })).toBe(
      true,
    );
    expect(G.isErrorBody({ code: "NOT_FOUND" })).toBe(false);
    expect(G.isErrorBody({ message: "x" })).toBe(false);
  });
});

describe("the enum lists equal the server schemas' options", () => {
  const progress = Shapes.Progress.shape;
  const step = progress.steps.element.shape;
  const enums: [string, readonly string[], readonly string[]][] = [
    ["JOB_STATES", G.JOB_STATES, progress.jobState.options],
    ["PROGRESS_STEPS", G.PROGRESS_STEPS, step.step.options],
    ["STEP_STATES", G.STEP_STATES, step.state.options],
    ["UPLOAD_STATES", G.UPLOAD_STATES, UPLOAD_STATES],
    ["RUN_PURPOSES", G.RUN_PURPOSES, RUN_PURPOSES],
    ["PART_STATES", G.PART_STATES, PartState.options],
    ["FINDING_CLASSES", G.FINDING_CLASSES, FindingView.shape.classText.options],
    ["FINDING_MARKS", G.FINDING_MARKS, FindingMarkValue.options],
    ["HELD_FIELDS", G.HELD_FIELDS, LINE_HELD_FIELDS],
    ["BILL_STAGES", G.BILL_STAGES, Shapes.BillStage.options],
    ["LETTER_TYPES", G.LETTER_TYPES, LETTER_TYPES],
    ["PAGE_PROMPT_KINDS", G.PAGE_PROMPT_KINDS, PAGE_PROMPT_KINDS],
    ["DOCUMENT_TYPES", G.DOCUMENT_TYPES, DOCUMENT_TYPES],
    ["CHECKLIST_ITEM_CODES", G.CHECKLIST_ITEM_CODES, CHECKLIST_ITEM_CODES],
  ];

  it.each(enums)("%s equals the schema's options exactly", (_name, guardList, schemaList) => {
    expect([...guardList]).toEqual([...schemaList]);
  });

  it.each(enums)("%s fails on a synthetic extra server value", (_name, guardList, schemaList) => {
    const widened = [...schemaList, "synthetic-new-value"];
    expect([...guardList]).not.toEqual(widened);
  });

  it("every report part the guard reads carries a state in the server schema", () => {
    for (const part of G.REPORT_PARTS) {
      expect(G.PART_STATES).toContain((REPORT[part] as Json).state);
    }
  });

  it("a new server value reaching a guard is refused until a screen handles it", () => {
    expect(G.isProgress({ ...PROGRESS, jobState: "synthetic-new-value" })).toBe(false);
    expect(
      G.isFileListing({ files: [{ ...LISTING.files[0], uploadState: "synthetic-new-value" }] }),
    ).toBe(false);
  });
});

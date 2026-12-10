// The stored shapes (R-19) and the catalogue entry types (TS-2) of findings-report (plan Step 5).
import {
  FirstLookSummary,
  MarksDocument,
  RevisionChunk,
  RevisionHeader,
  RevisionPointer,
  StoredFinding,
  WithheldFinding,
} from "@/units/findings-report/model/stored";
import { CheckProfile, LetterTemplate, Template } from "@/units/findings-report/model/catalogue";
import { chk, crn, idOf, lid } from "@/tests/fixtures/synthetic/findings-report/builders";

const ok = (schema: { safeParse(v: unknown): { success: boolean } }, v: unknown) =>
  schema.safeParse(v).success;
const para = { segments: [{ text: "Synthetic." }] };

const header = {
  schemaVersion: 1,
  revision: 1,
  reportId: idOf("rep_", 1),
  state: "building",
  checkRunId: crn(1),
  purpose: "full",
  startedAt: "2026-03-12T09:00:00Z",
  deadlineAt: "2026-03-12T09:00:50Z",
  ruleLibraryVersion: "1.2026-12-02",
  referenceDataVersions: {},
  contentVersion: "text-2026.12.1",
  outcomesDigest: "a".repeat(64),
  chunks: [{ part: "findings", index: 0, items: 1 }],
  lineCount: 1,
  findingCount: 1,
  withheldCount: 0,
};

const finding = {
  findingId: idOf("fnd_", 1),
  reportId: idOf("rep_", 1),
  revision: 1,
  checkRunId: crn(1),
  runPurpose: "full",
  groupKey: "chk_dup-01|4521|glove",
  resultKeys: ["DUP-01:" + "0".repeat(32)],
  checkIds: [chk("DUP-01")],
  kind: "finding",
  plainName: "The same charge appears more than once",
  category: "Medical Consumables",
  findingClass: "likely-error",
  confidence: "high",
  affectedAmount: 165_000,
  unallocatedDifference: 0,
  documentRefs: [],
  references: [{ source: "bill-arithmetic", version: "as-printed" }],
  route: "ask-the-hospital",
  complexLabel: false,
  folded: false,
  priceBreach: false,
  effort: "low",
  explanation: para,
  observation: para,
  potentialConcern: para,
  followUpActions: [{ ask: para, whom: "billing-desk", attach: [] }],
  letterKinds: ["billing-query-list"],
  letterSentence: "Line 2 appears twice.",
  deskSentence: "Line 2: please correct.",
  ruleLibraryVersion: "1.2026-12-02",
};

describe("stored shapes carry schemaVersion 1 and refuse any other (R-19)", () => {
  const cases: [
    string,
    { safeParse(v: unknown): { success: boolean } },
    Record<string, unknown>,
  ][] = [
    ["header", RevisionHeader, header],
    ["pointer", RevisionPointer, { schemaVersion: 1, reportId: idOf("rep_", 1), latestStarted: 1 }],
    ["chunk", RevisionChunk, { schemaVersion: 1, part: "findings", items: [finding] }],
    [
      "first look",
      FirstLookSummary,
      {
        schemaVersion: 1,
        checkRunId: crn(1),
        revision: 1,
        count: 0,
        topics: [],
        largestCategories: [],
        builtAt: "2026-03-12T09:00:00Z",
      },
    ],
    [
      "marks",
      MarksDocument,
      {
        schemaVersion: 1,
        marks: { [idOf("fnd_", 1)]: { mark: "will-ask", markedAt: "2026-03-12T09:00:00Z" } },
      },
    ],
  ];

  it.each(cases)("%s: version 1 parses, versions 0 and 2 are refused", (_name, schema, value) => {
    expect(ok(schema, value)).toBe(true);
    expect(ok(schema, { ...value, schemaVersion: 2 })).toBe(false);
    expect(ok(schema, { ...value, schemaVersion: 0 })).toBe(false);
    expect(ok(schema, { ...value, extra: true })).toBe(false);
  });

  it("a chunk's items must match its part", () => {
    expect(ok(RevisionChunk, { schemaVersion: 1, part: "evidence", items: [finding] })).toBe(false);
    expect(ok(RevisionChunk, { schemaVersion: 1, part: "unknown", items: [] })).toBe(false);
  });

  it("a header refuses an unknown state and a revision below 1", () => {
    expect(ok(RevisionHeader, { ...header, state: "current" })).toBe(false);
    expect(ok(RevisionHeader, { ...header, revision: 0 })).toBe(false);
  });

  it("a stored finding refuses an unknown mark-free field and a missing reference", () => {
    expect(ok(StoredFinding, finding)).toBe(true);
    expect(ok(StoredFinding, { ...finding, references: [] })).toBe(false);
    expect(ok(StoredFinding, { ...finding, followUpActions: [] })).toBe(false);
    expect(ok(StoredFinding, { ...finding, mark: "will-ask" })).toBe(false);
  });

  it("a withheld finding carries its affected amount and no wording (R-25)", () => {
    const withheld = {
      checkId: chk("RX-02"),
      groupKey: "chk_rx-02|4521|drug",
      reason: "missing-field",
      fieldName: "reference",
      affectedAmount: 50_000,
      unallocatedDifference: 0,
      lineIds: [lid(1)],
    };
    expect(ok(WithheldFinding, withheld)).toBe(true);
    expect(ok(WithheldFinding, { ...withheld, explanation: para })).toBe(false);
    expect(ok(WithheldFinding, { ...withheld, reason: "other" })).toBe(false);
  });
});

describe("catalogue entry types (TS-1, TS-2)", () => {
  it("templates are typed pieces: text, a named slot or a fact", () => {
    expect(ok(Template, ["At ", { slot: "location" }, ", ", { fact: "days" }])).toBe(true);
    expect(ok(Template, [{ slot: "patientUhid" }])).toBe(false);
    expect(ok(Template, [])).toBe(false);
  });

  it("a profile and a letter template refuse an unknown field", () => {
    const profile = {
      checkId: "chk_dup-01",
      plainName: "Same charge twice",
      defaultCategory: "Other",
      letterKinds: [],
      explanation: ["x"],
      observation: ["x"],
      concern: ["x"],
      actions: [{ ask: ["x"], whom: "billing-desk", attach: [] }],
      letterSentence: ["x"],
      deskSentence: ["x"],
      factsUsed: [],
      effortNote: "A short question.",
    };
    expect(ok(CheckProfile, profile)).toBe(true);
    expect(ok(CheckProfile, { ...profile, extra: 1 })).toBe(false);
    expect(
      ok(CheckProfile, { ...profile, actions: [{ ask: ["x"], whom: "insurer", attach: [] }] }),
    ).toBe(false);
    const letter = {
      templateId: "letter-itemised-bill-request",
      letterType: "itemised-bill-request",
      addressedTo: "billing-desk",
      title: "x",
      body: ["x"],
      bereavedBody: ["x"],
      disclaimer: "x",
      version: "1",
    };
    expect(ok(LetterTemplate, letter)).toBe(true);
    expect(ok(LetterTemplate, { ...letter, addressedTo: "insurer" })).toBe(false);
  });
});

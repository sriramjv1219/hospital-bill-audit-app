// internal-ui change note CN-IU13 (code-generation Steps 31 to 39; Q4): the browser-safe test-set
// lists equal the server's lists and schema fields, so the pages' checks and the label form can
// never drift from the API. Synthetic values only.
import * as Server from "@/contracts/server/schemas/operations";
import * as Vocabulary from "@/contracts/server/vocabulary/testSet";
import * as Shared from "@/contracts/shared/testSet/testSet";

const keys = (schema: { shape: Record<string, unknown> }) => Object.keys(schema.shape).sort();
const sorted = (list: readonly string[]) => [...list].sort();
const element = (schema: unknown) =>
  (schema as { element: { shape: Record<string, unknown> } }).element;

describe("browser-safe test-set lists (CN-IU13)", () => {
  it("copies the server vocabulary exactly", () => {
    expect(Shared.TEST_BILL_FORMATS).toEqual(Vocabulary.TEST_BILL_FORMATS);
    expect(Shared.CAPTURE_QUALITIES).toEqual(Vocabulary.CAPTURE_QUALITIES);
    expect(Shared.BILL_TYPES).toEqual(Vocabulary.BILL_TYPES);
    expect(Shared.TEST_BILL_SOURCES).toEqual(Vocabulary.TEST_BILL_SOURCES);
    expect(Shared.TEST_BILL_STATES).toEqual(Vocabulary.TEST_BILL_STATES);
    expect(Shared.BILL_FEATURES).toEqual(Vocabulary.BILL_FEATURES);
    expect(Shared.SYNTHETIC_NOTICE).toBe(Vocabulary.SYNTHETIC_NOTICE);
    expect(Shared.CELL_TEXT_MAX).toBe(Vocabulary.CELL_TEXT_MAX);
    expect(Shared.COVERAGE_LABEL_PATTERN.source).toBe(Vocabulary.COVERAGE_LABEL_PATTERN.source);
    expect(Shared.CELL_FIELD_PATTERN.source).toBe(Vocabulary.CELL_FIELD_PATTERN.source);
  });

  it("fits quality to format as the server does, for every pair", () => {
    for (const format of Shared.TEST_BILL_FORMATS) {
      for (const quality of Shared.CAPTURE_QUALITIES) {
        expect(Shared.qualityFitsFormat(format, quality)).toBe(
          Vocabulary.qualityFitsFormat(format, quality),
        );
      }
    }
  });

  it("copies the server limits exactly", () => {
    expect(Shared.CHUNK_SIZE).toBe(Server.CHUNK_SIZE);
    expect(Shared.MAX_TEST_BILL_PAGES).toBe(Server.MAX_TEST_BILL_PAGES);
    expect(Shared.MAX_TEST_PAGE_BYTES).toBe(Server.MAX_TEST_PAGE_BYTES);
    expect(Shared.LABEL_DRAFT_MAX_BYTES).toBe(Server.LABEL_DRAFT_MAX_BYTES);
  });

  it("lists the coverage, consent and synthetic-set fields of the schemas", () => {
    expect(sorted(Shared.COVERAGE_FIELDS)).toEqual(keys(Server.TestBillCoverage));
    expect(sorted(Shared.NEW_CONSENT_FIELDS)).toEqual(keys(Server.NewConsentInput));
    expect(Server.NewConsentInput.shape.consentKind.value).toBe(Shared.CONSENT_KIND);
    const set = Server.RegisterSyntheticSetInput;
    expect(sorted(["staffId", ...Shared.SYNTHETIC_SET_FIELDS])).toEqual(keys(set));
    expect(sorted(Shared.SYNTHETIC_MANIFEST_FIELDS)).toEqual(keys(set.shape.manifest));
    expect(sorted(Shared.SYNTHETIC_BILL_FIELDS)).toEqual(keys(Server.SyntheticSetBill));
  });

  it("lists every field of the label envelope, its page lines and its issue labels (Q4)", () => {
    const envelope = Server.LabelEnvelope;
    expect(sorted(Shared.LABEL_ENVELOPE_FIELDS)).toEqual(keys(envelope));
    expect(envelope.shape.schemaVersion.value).toBe(Shared.LABEL_ENVELOPE_VERSION);
    const pageLines = element(envelope.shape.pageLines);
    expect(sorted(Shared.PAGE_LINES_FIELDS)).toEqual(keys(pageLines));
    const line = element(pageLines.shape.lines);
    expect(sorted(Shared.PAGE_LINE_FIELDS)).toEqual(keys(line));
    expect(sorted(Shared.CELL_FIELDS)).toEqual(keys(element(line.shape.cells)));
    const issue = element(envelope.shape.issueLabels);
    expect(sorted(Shared.ISSUE_LABEL_FIELDS)).toEqual(keys(issue));
    expect(sorted(Shared.LINE_POSITION_FIELDS)).toEqual(keys(element(issue.shape.lines)));
    expect(sorted(Shared.LINE_POSITION_FIELDS)).toEqual(keys(Server.LinePosition));
  });

  it("matches the label envelope's size limits", () => {
    const line = { cells: [{ field: "amount", text: "x" }], features: [] };
    const envelope = (pageLines: unknown, issueLabels: unknown[] = []) => ({
      schemaVersion: 1,
      labelledBill: {},
      pageLines,
      issueLabels,
    });
    const page = (lines: unknown[]) => [{ pageNumber: 1, lines }];
    const ok = (value: unknown) => Server.LabelEnvelope.safeParse(value).success;
    expect(ok(envelope(page(Array(Shared.MAX_PAGE_LINES).fill(line))))).toBe(true);
    expect(ok(envelope(page(Array(Shared.MAX_PAGE_LINES + 1).fill(line))))).toBe(false);
    const wide = { cells: Array(Shared.MAX_LINE_CELLS + 1).fill(line.cells[0]), features: [] };
    expect(ok(envelope(page([wide])))).toBe(false);
    const issue = { checkId: "chk_los-01", lines: [] };
    expect(ok(envelope(page([line]), Array(Shared.MAX_ISSUE_LABELS).fill(issue)))).toBe(true);
    expect(ok(envelope(page([line]), Array(Shared.MAX_ISSUE_LABELS + 1).fill(issue)))).toBe(false);
  });

  it("lists the settlement fields, resolutions and limits of the reconcile schema", () => {
    expect(sorted(Shared.SETTLEMENT_FIELDS)).toEqual(keys(Server.SettlementInput));
    expect(Server.SettlementInput.shape.resolution.options).toEqual([
      ...Shared.SETTLEMENT_RESOLUTIONS,
    ]);
    const settle = (over: Record<string, unknown>) =>
      Server.SettlementInput.safeParse({
        differenceKey: "cell:1:1:amount",
        resolution: "new-value",
        value: "x",
        reason: "r",
        ...over,
      }).success;
    expect(settle({ reason: "r".repeat(Shared.SETTLEMENT_REASON_MAX) })).toBe(true);
    expect(settle({ reason: "r".repeat(Shared.SETTLEMENT_REASON_MAX + 1) })).toBe(false);
    expect(settle({ value: "v".repeat(Shared.SETTLEMENT_VALUE_MAX + 1) })).toBe(false);
    expect(settle({ publicSourceRef: "s".repeat(Shared.PUBLIC_SOURCE_MAX + 1) })).toBe(false);
    const reconcile = Server.ReconcileInput.shape.reason;
    expect(reconcile.safeParse("r".repeat(Shared.SETTLEMENT_REASON_MAX + 1)).success).toBe(false);
  });

  it("matches the identifier-check outcomes and the reference-code and ID patterns", () => {
    expect(Server.IdentifierCheckInput.shape.outcome.options).toEqual([
      ...Shared.IDENTIFIER_CHECK_OUTCOMES,
    ]);
    for (const code of ["ABC123", "abcdefgh12345678", "A1B2C3D4E5"]) {
      expect(Shared.REFERENCE_CODE_PATTERN.test(code)).toBe(true);
      expect(Server.ReferenceCode.safeParse(code).success).toBe(true);
    }
    for (const code of ["ABC12", "x".repeat(17), "ABC-123"]) {
      expect(Shared.REFERENCE_CODE_PATTERN.test(code)).toBe(false);
      expect(Server.ReferenceCode.safeParse(code).success).toBe(false);
    }
    const bill = "tbl_AAAAAAAAAAAAAAAAAAAAAA";
    expect(Shared.TEST_BILL_ID_PATTERN.test(bill)).toBe(true);
    expect(Server.SyntheticSetBill.shape.testBillId.safeParse(bill).success).toBe(true);
    expect(Shared.TEST_BILL_ID_PATTERN.test("tbl_short")).toBe(false);
    expect(Shared.CONSENT_ID_PATTERN.test("ccn_AAAAAAAAAAAAAAAAAAAAAA")).toBe(true);
    expect(Server.ConsentChoice.safeParse({ existing: "ccn_AAAAAAAAAAAAAAAAAAAAAA" }).success).toBe(
      true,
    );
    expect(Shared.CHECK_ID_PATTERN.test("chk_los-01")).toBe(true);
    expect(Shared.SHA256_PATTERN.test("a".repeat(64))).toBe(true);
    expect(Shared.SHA256_PATTERN.test("A".repeat(64))).toBe(false);
    const version = Server.AnswerKeyInput.shape.generatorVersion;
    for (const label of ["gen-1.2_a", "x".repeat(64), "", "x".repeat(65), "a b", "a/b"]) {
      expect(Shared.VERSION_LABEL_PATTERN.test(label)).toBe(version.safeParse(label).success);
    }
    const fingerprint = Server.AnswerKeyInput.shape.fingerprint;
    for (const hex of ["a".repeat(64), "A".repeat(64), "a".repeat(63)]) {
      expect(Shared.SHA256_PATTERN.test(hex)).toBe(fingerprint.safeParse(hex).success);
    }
  });
});

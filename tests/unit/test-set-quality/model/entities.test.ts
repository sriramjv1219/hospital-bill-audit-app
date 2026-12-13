import {
  BillFileRecord,
  LabelRecord,
  TestBillRecord,
  UploadSessionRecord,
} from "@/units/test-set-quality/model/entities";
import { newRecordId } from "@/units/test-set-quality/model/recordIds";
import { parseStrict } from "@/units/test-set-quality/model/parseStrict";
import { RegisterTestBillInput } from "@/contracts/server/schemas/operations";
import { billRecord } from "./fixtures";

describe("entity schemas (entities.md)", () => {
  it("accepts a synthetic bill record and refuses an unlisted field", () => {
    expect(TestBillRecord.safeParse(billRecord()).success).toBe(true);
    expect(TestBillRecord.safeParse({ ...billRecord(), phone: "x" }).success).toBe(false);
  });

  it("refuses a bill file over 25,000,000 bytes or with no page count", () => {
    const file = {
      testBillId: "tbl_AAAAAAAAAAAAAAAAAAAAAA",
      kind: "redacted",
      pageNumber: 1,
      fileFormat: "png",
      sha256: "a".repeat(64),
      sizeBytes: 10,
      storedAt: "2026-12-13T10:00:00.000Z",
      pageCount: 1,
      pagesRendered: 1,
      renderAttempts: 0,
    };
    expect(BillFileRecord.safeParse(file).success).toBe(true);
    expect(BillFileRecord.safeParse({ ...file, sizeBytes: 25_000_001 }).success).toBe(false);
    expect(BillFileRecord.safeParse({ ...file, pageCount: undefined }).success).toBe(false);
  });

  it("keeps an upload's chunk sizes by number 1 to 6", () => {
    const upload = {
      uploadId: "upl_AAAAAAAAAAAAAAAAAAAAAA",
      testBillId: "tbl_AAAAAAAAAAAAAAAAAAAAAA",
      pageNumber: 1,
      format: "png",
      totalBytes: 10,
      chunkCount: 1,
      chunks: { "1": 10 },
      state: "open",
      createdBy: "stf_AAAAAAAAAAAAAAAAAAAAAA",
      createdAt: "2026-12-13T10:00:00.000Z",
      expiresAt: "2026-12-14T10:00:00.000Z",
    };
    expect(UploadSessionRecord.safeParse(upload).success).toBe(true);
    expect(UploadSessionRecord.safeParse({ ...upload, chunks: { "7": 1 } }).success).toBe(false);
  });

  it("refuses a label with no page lines", () => {
    expect(
      LabelRecord.safeParse({
        labelId: newRecordId("label"),
        testBillId: "tbl_AAAAAAAAAAAAAAAAAAAAAA",
        labeller: "stf_AAAAAAAAAAAAAAAAAAAAAA",
        labelledBill: {},
        pageLines: [],
        issueLabels: [],
        submittedAt: "2026-12-13T10:00:00.000Z",
        frozen: false,
      }).success,
    ).toBe(false);
  });

  it("makes record IDs with their prefixes, all different", () => {
    const made = new Set(Array.from({ length: 50 }, () => newRecordId("decision")));
    expect(made.size).toBe(50);
    for (const id of made) expect(id).toMatch(/^rsd_[A-Za-z0-9_-]{22}$/);
  });
});

describe("parseStrict (TS-7)", () => {
  it("names the failing path without echoing input", () => {
    const answer = parseStrict(RegisterTestBillInput, {
      staffId: "secret-value-123",
      source: "synthetic",
    });
    expect(answer.ok).toBe(false);
    if (!answer.ok) {
      expect(answer.error.code).toBe("VALIDATION_FAILED");
      expect(answer.error.reason).not.toContain("secret-value-123");
    }
  });

  it("does not echo an unlisted key's name", () => {
    const answer = parseStrict(RegisterTestBillInput, {
      staffId: "stf_AAAAAAAAAAAAAAAAAAAAAA",
      source: "beta",
      MyPhone9876: 1,
    });
    expect(answer.ok).toBe(false);
    if (!answer.ok) expect(answer.error.reason).not.toContain("MyPhone9876");
  });

  it("answers the parsed value when it fits", () => {
    const answer = parseStrict(RegisterTestBillInput, {
      staffId: "stf_AAAAAAAAAAAAAAAAAAAAAA",
      source: "synthetic",
      testBillId: "tbl_AAAAAAAAAAAAAAAAAAAAAA",
      coverage: billRecord().coverage,
      answerKey: { fingerprint: "a".repeat(64), generatorVersion: "1.0.0" },
    });
    expect(answer.ok).toBe(true);
  });
});

// Step 6: strict shapes, request bodies and operation inputs (NFR7.1, NFR7.2).
import { parseInput } from "@/contracts/server/schemas/parse";
import {
  AnnounceUploadBody,
  CaseConfirmationBody,
  ConsentBody,
  DeclarationBody,
  LineCorrectionBody,
  PromotionBody,
  StartSessionBody,
} from "@/contracts/server/schemas/requests";
import {
  AppendChunkInput,
  CHUNK_SIZE,
  EndSessionInput,
  RecordDeclarationInput,
  ScheduledJobInput,
} from "@/contracts/server/schemas/operations";
import {
  EndingProgress,
  LINE_HELD_FIELDS,
  LineView,
  PageReading,
  Progress,
  ReportContent,
} from "@/contracts/server/schemas/shapes";
import markupReport from "@/tests/fixtures/synthetic/findings-report/report-content-markup.json";
import { fakeId } from "../harness/builders";

function code(schema: Parameters<typeof parseInput>[0], value: unknown) {
  const result = parseInput(schema, value);
  return result.ok ? "OK" : result.error.code;
}

const position = { page: 1, box: { x: 0.1, y: 0.1, w: 0.5, h: 0.05 } };
const reading = {
  readerName: "recorded-output",
  readerVersion: "1",
  pageNumber: 1,
  legibility: 0.95,
  headerFields: [{ field: "hospitalName", text: "Synthetic Hospital", confidence: 0.9, position }],
  lineItems: [{ cells: [{ field: "net", text: "-450.00", confidence: 0.9, position }], position }],
  totals: [],
  dischargeSummaryFields: [],
  unreadLines: [],
};

describe("request bodies are strict (NFR7.2)", () => {
  it("accepts a valid consent body and refuses an extra top-level field", () => {
    const consent = {
      noticeShown: true,
      processingConsent: true,
      noticeVersion: "notice-2026-12-27",
      consentWordingVersion: "consent-2026-12-27",
    };
    expect(code(ConsentBody, consent)).toBe("OK");
    expect(code(ConsentBody, { ...consent, admin: true })).toBe("VALIDATION_FAILED");
    expect(code(ConsentBody, { ...consent, betaConsent: true })).toBe("VALIDATION_FAILED");
    expect(code(ConsentBody, { noticeShown: true, processingConsent: true })).toBe(
      "VALIDATION_FAILED",
    );
  });

  it("refuses a wrong type and a missing required field", () => {
    expect(code(ConsentBody, { noticeShown: "yes", processingConsent: true })).toBe(
      "VALIDATION_FAILED",
    );
    expect(code(DeclarationBody, { relationship: "self" })).toBe("VALIDATION_FAILED");
    expect(code(DeclarationBody, { relationship: "neighbour", authorisedToShare: true })).toBe(
      "VALIDATION_FAILED",
    );
  });

  it("accepts an empty start-session body and nothing else", () => {
    expect(code(StartSessionBody, {})).toBe("OK");
    expect(code(StartSessionBody, { sessionId: "x" })).toBe("VALIDATION_FAILED");
  });

  it("checks the upload announcement: size at least 1, digest and media type forms", () => {
    const body = {
      fileName: "bill.pdf",
      sizeBytes: 25_000_001,
      sha256: "a".repeat(64),
      mediaType: "application/pdf",
      groupingKey: "g1",
    };
    expect(code(AnnounceUploadBody, body)).toBe("OK"); // size limit is document-intake's (D-CD16)
    expect(code(AnnounceUploadBody, { ...body, sizeBytes: 0 })).toBe("VALIDATION_FAILED");
    expect(code(AnnounceUploadBody, { ...body, sha256: "xyz" })).toBe("VALIDATION_FAILED");
    expect(code(AnnounceUploadBody, { ...body, mediaType: "pdf" })).toBe("VALIDATION_FAILED");
  });

  it("refuses a bad date and an unknown field in a case confirmation", () => {
    expect(code(CaseConfirmationBody, { admissionDate: "2026-11-01" })).toBe("OK");
    expect(code(CaseConfirmationBody, { admissionDate: "01/11/2026" })).toBe("VALIDATION_FAILED");
    expect(code(CaseConfirmationBody, { patientName: "Synthetic" })).toBe("VALIDATION_FAILED");
  });

  it("checks enums and ID kinds in C1 and C2 bodies", () => {
    expect(code(LineCorrectionBody, { field: "netAmount", newValue: "-45000" })).toBe("OK");
    expect(code(LineCorrectionBody, { field: "sessionId", newValue: "x" })).toBe(
      "VALIDATION_FAILED",
    );
    expect(
      code(PromotionBody, { checkId: "chk_duplicate-charges", accuracyRunId: fakeId("arn_") }),
    ).toBe("OK");
    expect(
      code(PromotionBody, { checkId: "chk_duplicate-charges", accuracyRunId: fakeId("prm_") }),
    ).toBe("VALIDATION_FAILED");
  });
});

describe("shapes are strict at every depth", () => {
  it("accepts a page reading and refuses an extra nested field", () => {
    expect(code(PageReading, reading)).toBe("OK");
    const nested = { ...reading, headerFields: [{ ...reading.headerFields[0], raw: "x" }] };
    expect(code(PageReading, nested)).toBe("VALIDATION_FAILED");
  });

  it("refuses a position box outside the page", () => {
    const bad = {
      ...reading,
      lineItems: [{ cells: [], position: { page: 1, box: { x: 2, y: 0, w: 0, h: 0 } } }],
    };
    expect(code(PageReading, bad)).toBe("VALIDATION_FAILED");
  });

  it("checks ending progress values", () => {
    const progress = {
      reason: "idle",
      jobCancelled: true,
      consentedRecordStep: "not-needed",
      ownersConfirmed: ["document-intake"],
      endingSince: "2026-11-15T10:00:00Z",
    };
    expect(code(EndingProgress, progress)).toBe("OK");
    expect(code(EndingProgress, { ...progress, reason: "expired" })).toBe("VALIDATION_FAILED");
  });

  it("checks the C1 progress shape and the stub report shape", () => {
    const steps = ["read", "bill-model", "checks", "findings", "report"].map((step) => ({
      step,
      state: "done",
    }));
    const progress = {
      jobState: "completed",
      steps,
      reportReady: true,
      tooLong: false,
      firstLookReady: true,
      failedPages: 0,
    };
    expect(code(Progress, progress)).toBe("OK");
    expect(code(Progress, { ...progress, failedPages: -1 })).toBe("VALIDATION_FAILED");
    // The synthetic markup fixture the screen, PDF and Playwright tests use is a valid report
    // content (CN-19); an extra field or another schema version is refused.
    expect(code(ReportContent, markupReport)).toBe("OK");
    expect(code(ReportContent, { ...markupReport, kind: "real-report" })).toBe("VALIDATION_FAILED");
    expect(code(ReportContent, { ...markupReport, schemaVersion: 2 })).toBe("VALIDATION_FAILED");
  });
});

describe("operation inputs (C7 to C14)", () => {
  const sessionId = fakeId("ses_");

  it("checks the ID kind of a session-scoped input", () => {
    expect(code(EndSessionInput, { sessionId, reason: "discarded" })).toBe("OK");
    expect(code(EndSessionInput, { sessionId: fakeId("fil_"), reason: "discarded" })).toBe(
      "VALIDATION_FAILED",
    );
  });

  it("extends the declaration body with the session ID", () => {
    expect(
      code(RecordDeclarationInput, { sessionId, relationship: "self", authorisedToShare: true }),
    ).toBe("OK");
    expect(code(RecordDeclarationInput, { relationship: "self", authorisedToShare: true })).toBe(
      "VALIDATION_FAILED",
    );
  });

  it("refuses an empty chunk and one over 4 MiB", () => {
    const base = { sessionId, fileId: fakeId("fil_"), offset: 0 };
    expect(code(AppendChunkInput, { ...base, bytes: new Uint8Array(CHUNK_SIZE) })).toBe("OK");
    expect(code(AppendChunkInput, { ...base, bytes: new Uint8Array(CHUNK_SIZE + 1) })).toBe(
      "VALIDATION_FAILED",
    );
    expect(code(AppendChunkInput, { ...base, bytes: new Uint8Array(0) })).toBe("VALIDATION_FAILED");
    expect(code(AppendChunkInput, { ...base, offset: -1, bytes: new Uint8Array(1) })).toBe(
      "VALIDATION_FAILED",
    );
  });

  it("accepts a ScheduledJob-shaped value and refuses one without run", () => {
    const job = {
      name: "j",
      schedule: "every minute",
      intervalSeconds: 60,
      run: async () => ({ ok: true }),
    };
    expect(code(ScheduledJobInput, job)).toBe("OK");
    expect(code(ScheduledJobInput, { ...job, run: "x" })).toBe("VALIDATION_FAILED");
    expect(code(ScheduledJobInput, null)).toBe("VALIDATION_FAILED");
  });
});

// family-ui code generation Step 9 (CN-FU8): the held fields and the MRP on a line, and the MRP as
// a correctable field.
describe("LineView and LineCorrectionBody after CN-FU8", () => {
  const view = {
    lineId: fakeId("lin_"),
    sourcePage: 1,
    originalDescription: "Synthetic tablet",
    category: "Pharmacy (drugs)",
    netAmount: { value: "20.00", confidence: 0.6, confirmed: false },
    confirmed: false,
    toConfirm: true,
  };

  it("accepts heldBy with the nine field names and an MRP", () => {
    const fields = [...LINE_HELD_FIELDS];
    expect(fields).toEqual([
      "description",
      "serviceDate",
      "quantity",
      "unitRate",
      "grossAmount",
      "discount",
      "tax",
      "netAmount",
      "mrp",
    ]);
    const full = {
      ...view,
      mrp: { value: "25.00", confidence: 0.5, confirmed: false },
      heldBy: fields.map((field) => ({ field, needsValue: false })),
    };
    expect(code(LineView, full)).toBe("OK");
    expect(code(LineView, view)).toBe("OK");
  });

  it("refuses an unknown held field, a missing needsValue or an extra key", () => {
    expect(code(LineView, { ...view, heldBy: [{ field: "category", needsValue: false }] })).toBe(
      "VALIDATION_FAILED",
    );
    expect(code(LineView, { ...view, heldBy: [{ field: "mrp" }] })).toBe("VALIDATION_FAILED");
    expect(
      code(LineView, { ...view, heldBy: [{ field: "mrp", needsValue: true, value: "x" }] }),
    ).toBe("VALIDATION_FAILED");
  });

  it("takes mrp as a correctable field", () => {
    expect(code(LineCorrectionBody, { field: "mrp", newValue: "2500" })).toBe("OK");
    expect(code(LineCorrectionBody, { field: "batch", newValue: "x" })).toBe("VALIDATION_FAILED");
  });
});

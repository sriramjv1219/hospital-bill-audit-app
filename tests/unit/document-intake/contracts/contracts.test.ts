// Contract tests for document-intake's Group 1 additions (code-generation Step 4; CN-DI2 to
// CN-DI5). Synthetic values only.
import { ID_KIND_NAMES, ID_KINDS } from "@/contracts/server/ids/kinds";
import { newId } from "@/contracts/server/ids/newId";
import { ids } from "@/contracts/server/schemas/primitives";
import { parseInput } from "@/contracts/server/schemas/parse";
import { ERROR_REGISTRY, httpStatusFor, messageKeyFor } from "@/contracts/server/errors/registry";
import { failAlreadyUploaded, failPasswordWrong, fail } from "@/contracts/server/errors/result";
import { mapFailure } from "@/contracts/server/routes/errorResponse";
import {
  AnnounceFileInput,
  FileListing,
  GroupingKey,
  ListedFile,
  REFUSAL_CODES,
  UPLOAD_STATES,
} from "@/contracts/server/schemas/operations";
import { AnnounceUploadBody } from "@/contracts/server/schemas/requests";
import {
  CHECKLIST_ITEM_CODES,
  Checklist,
  DOCUMENT_TYPES,
  DocumentType,
} from "@/contracts/server/schemas/shapes";
import { ALERT_EVENTS, LOG_EVENTS, LOG_STEPS } from "@/contracts/server/log/events";
import { LOG_VALUE_UNITS, VALIDATED_LABELS } from "@/contracts/server/log/logger";
import { hasText, TEXT } from "@/text/catalogue";
import * as SharedProtocol from "@/contracts/server/renderer/protocol";
import * as TsqProtocol from "@/units/test-set-quality/render/protocol";
import {
  encodeIntakeAnswerHeader,
  encodeIntakeRequestPrefix,
  MAX_INTAKE_HEADER_BYTES,
  MAX_PASSWORD_BYTES,
  MAX_PART_BYTES,
  parseIntakeAnswerHeader,
  parseIntakeRequestLine,
  parsePasswordLength,
  type IntakeAnswerHeader,
  type IntakeRequest,
} from "@/contracts/server/renderer/protocol";
import { SessionLivenessStandIn } from "@/contracts/standins/sessionLiveness";
import { BetaConsentLookupStandIn } from "@/contracts/standins/betaConsentLookup";
import type { BetaConsentId, SessionId } from "@/contracts/types/ids";

const SESSION = `ses_${"A".repeat(22)}` as SessionId;
const SHA = "a".repeat(64);
const REQUEST_ID = `req_${"B".repeat(22)}`;

function code(schema: Parameters<typeof parseInput>[0], value: unknown): string {
  const result = parseInput(schema, value);
  return result.ok ? "OK" : result.error.code;
}

describe("ID kinds (CN-DI3)", () => {
  it("adds DocumentId (doc_) and ChecklistId (dcl_), session-scoped and never in a URL path", () => {
    expect(ID_KINDS.DocumentId).toMatchObject({
      prefix: "doc_",
      sessionScoped: true,
      inUrlPath: false,
    });
    expect(ID_KINDS.ChecklistId).toMatchObject({
      prefix: "dcl_",
      sessionScoped: true,
      inUrlPath: false,
    });
    const prefixes = ID_KIND_NAMES.map((k) => ID_KINDS[k].prefix);
    expect(new Set(prefixes).size).toBe(ID_KIND_NAMES.length);
  });

  it("mints and parses both kinds, refusing the other kind's prefix", () => {
    const documentId = newId("DocumentId");
    const checklistId = newId("ChecklistId");
    expect(documentId).toMatch(/^doc_[A-Za-z0-9_-]{22}$/);
    expect(checklistId).toMatch(/^dcl_[A-Za-z0-9_-]{22}$/);
    expect(code(ids.DocumentId, documentId)).toBe("OK");
    expect(code(ids.ChecklistId, checklistId)).toBe("OK");
    expect(code(ids.DocumentId, checklistId)).toBe("VALIDATION_FAILED");
    expect(code(ids.ChecklistId, `chk_${"A".repeat(22)}`)).toBe("VALIDATION_FAILED");
  });
});

describe("error codes (CN-DI2)", () => {
  const added = {
    BILL_STAGE_REQUIRED: 409,
    UNSUPPORTED_FORMAT: 415,
    ALREADY_UPLOADED: 409,
    FILE_DAMAGED: 422,
    PASSWORD_ATTEMPTS_USED: 422,
    REPLACEMENT_NOT_ONE_PAGE: 422,
    TIMED_OUT: 422,
  } as const;

  it.each(Object.entries(added))("%s reaches the browser as itself with status %i", (c, status) => {
    const definition = ERROR_REGISTRY[c as keyof typeof added];
    expect(definition.browserCode).toBe(c);
    expect(httpStatusFor(definition)).toBe(status);
    expect(hasText(messageKeyFor(c as keyof typeof added))).toBe(true);
  });

  it("names the limit in every limit message (BR2.5)", () => {
    expect(TEXT["error.limit-files"]).toContain("20");
    expect(TEXT["error.limit-file-size"]).toContain("25 MB");
    expect(TEXT["error.limit-pages"]).toContain("60");
  });

  it("carries attemptsLeft only on PASSWORD_WRONG and fileId only on ALREADY_UPLOADED", () => {
    const wrong = failPasswordWrong("wrong password", 3);
    expect(wrong.error).toEqual({
      code: "PASSWORD_WRONG",
      reason: "wrong password",
      attemptsLeft: 3,
    });
    expect(mapFailure(wrong.error).body).toEqual({
      code: "PASSWORD_WRONG",
      message: TEXT["error.password-wrong"],
      attemptsLeft: 3,
    });
    const fileId = `fil_${"C".repeat(22)}`;
    const again = failAlreadyUploaded("already received", fileId);
    expect(mapFailure(again.error)).toEqual({
      status: 409,
      body: { code: "ALREADY_UPLOADED", message: TEXT["error.already-uploaded"], fileId },
    });
    // Neither field leaks onto another code, and the reason never reaches the body.
    const other = mapFailure({ code: "FILE_DAMAGED", reason: "r", attemptsLeft: 2, fileId });
    expect(other.body).toEqual({ code: "FILE_DAMAGED", message: TEXT["error.file-damaged"] });
    expect(failPasswordWrong("x", -4).error.attemptsLeft).toBe(0);
    expect(fail("PASSWORD_WRONG", "x").error).not.toHaveProperty("attemptsLeft");
  });
});

describe("C8 inputs and answers (CN-DI2)", () => {
  const announce = {
    sessionId: SESSION,
    fileName: "synthetic-bill.pdf",
    sizeBytes: 1000,
    sha256: SHA,
    mediaType: "application/pdf",
    groupingKey: "g-1_A",
  };

  it("requires groupingKey on announce, at most 64 URL-safe characters", () => {
    expect(code(AnnounceFileInput, announce)).toBe("OK");
    const { groupingKey: _drop, ...without } = announce;
    void _drop;
    expect(code(AnnounceFileInput, without)).toBe("VALIDATION_FAILED");
    expect(code(GroupingKey, "a".repeat(64))).toBe("OK");
    expect(code(GroupingKey, "a".repeat(65))).toBe("VALIDATION_FAILED");
    expect(code(GroupingKey, "")).toBe("VALIDATION_FAILED");
    expect(code(GroupingKey, "a b")).toBe("VALIDATION_FAILED");
  });

  it("takes replacesPageId only as a PageId and refuses unknown fields", () => {
    expect(code(AnnounceFileInput, { ...announce, replacesPageId: `pag_${"D".repeat(22)}` })).toBe(
      "OK",
    );
    expect(code(AnnounceFileInput, { ...announce, replacesPageId: `fil_${"D".repeat(22)}` })).toBe(
      "VALIDATION_FAILED",
    );
    expect(code(AnnounceFileInput, { ...announce, extra: 1 })).toBe("VALIDATION_FAILED");
  });

  it("takes groupingKey and replacesPageId in the C1 body too", () => {
    const { sessionId: _s, ...body } = announce;
    void _s;
    expect(code(AnnounceUploadBody, body)).toBe("OK");
    expect(code(AnnounceUploadBody, { ...body, groupingKey: undefined })).toBe("VALIDATION_FAILED");
    expect(code(AnnounceUploadBody, { ...body, password: "x" })).toBe("VALIDATION_FAILED");
  });

  it("lists files strictly, with no name and only closed-list states and codes", () => {
    const listed = {
      fileId: `fil_${"E".repeat(22)}`,
      documentId: `doc_${"E".repeat(22)}`,
      position: 1,
      uploadState: "complete",
      receivedBytes: 1000,
      sizeBytes: 1000,
      sha256: SHA,
      documentType: "final-bill",
      typeSource: "pdf-words",
      pageCount: 3,
      passwordProtected: false,
    };
    expect(code(FileListing, { files: [listed] })).toBe("OK");
    expect(code(ListedFile, { ...listed, fileName: "bill.pdf" })).toBe("VALIDATION_FAILED");
    expect(code(ListedFile, { ...listed, uploadState: "deleted" })).toBe("VALIDATION_FAILED");
    expect(code(ListedFile, { ...listed, refusalCode: "INTERNAL" })).toBe("VALIDATION_FAILED");
    expect(code(ListedFile, { ...listed, attemptsLeft: 6 })).toBe("VALIDATION_FAILED");
    for (const refusalCode of REFUSAL_CODES) {
      expect(code(ListedFile, { ...listed, uploadState: "refused", refusalCode })).toBe("OK");
    }
    expect(UPLOAD_STATES).toHaveLength(8);
  });

  it("fixes the 14 document types and the checklist item codes", () => {
    expect(DOCUMENT_TYPES).toHaveLength(14);
    expect(DOCUMENT_TYPES).toContain("unclassified-bill");
    expect(DOCUMENT_TYPES).not.toContain("itemised-bill");
    expect(code(DocumentType, "itemised-bill")).toBe("VALIDATION_FAILED");
    expect(CHECKLIST_ITEM_CODES).toEqual(
      expect.arrayContaining([
        "itemised-bill",
        "estimate-or-package-letter",
        "implant-invoice-or-sticker",
      ]),
    );
    expect(CHECKLIST_ITEM_CODES).toHaveLength(17);
  });

  it("answers the checklist with its bill stage and item codes only", () => {
    const answer = {
      billStage: "at-discharge",
      present: ["final-bill"],
      missing: ["discharge-summary"],
      optional: ["implant-invoice-or-sticker"],
      pagePrompts: [],
    };
    expect(code(Checklist, answer)).toBe("OK");
    expect(code(Checklist, { ...answer, missing: ["anything"] })).toBe("VALIDATION_FAILED");
    expect(code(Checklist, { ...answer, billStage: "later" })).toBe("VALIDATION_FAILED");
  });
});

describe("event registry (CN-DI2)", () => {
  it("adds the unit's events, the stale-original alert, its steps, labels and unit name", () => {
    expect(Object.keys(LOG_EVENTS)).toEqual(
      expect.arrayContaining([
        "document-intake.call",
        "document-intake.completion",
        "document-intake.render",
        "document-intake.busy",
        "document-intake.cut-reverted",
        "document-intake.deletion",
        "document-intake.permits",
      ]),
    );
    expect(ALERT_EVENTS).toContain("alert.document-intake.stale-original");
    expect(LOG_STEPS).toEqual(
      expect.arrayContaining(["document-intake-sweep", "document-intake-cut"]),
    );
    expect(VALIDATED_LABELS).toEqual(
      expect.arrayContaining(["intakeOperation", "intakeOutcome", "rendererMode", "busyReason"]),
    );
    expect(LOG_VALUE_UNITS).toContain("document-intake");
  });
});

describe("renderer protocol (CN-DI5)", () => {
  it("is the same module at test-set-quality's old path (no drift)", () => {
    expect(TsqProtocol.parseAnswer).toBe(SharedProtocol.parseAnswer);
    expect(TsqProtocol.encodeRequest).toBe(SharedProtocol.encodeRequest);
    expect(Object.keys(TsqProtocol).sort()).toEqual(Object.keys(SharedProtocol).sort());
  });

  const request: IntakeRequest = { requestId: REQUEST_ID, mode: "intake-cut", maxPages: 60 };

  it("frames a request as header line, 4-byte password length, password", () => {
    const password = new TextEncoder().encode("synthetic-pass");
    const framed = encodeIntakeRequestPrefix(request, password);
    if (!framed.ok) throw new Error(framed.reason);
    const bytes = framed.value;
    const newline = bytes.indexOf(0x0a);
    const header = new TextDecoder().decode(bytes.subarray(0, newline));
    expect(header).not.toContain("synthetic-pass");
    expect(parseIntakeRequestLine(header)).toEqual({ ok: true, value: request });
    const length = parsePasswordLength(bytes.subarray(newline + 1, newline + 5));
    expect(length).toEqual({ ok: true, value: password.byteLength });
    expect(new TextDecoder().decode(bytes.subarray(newline + 5))).toBe("synthetic-pass");
    const none = encodeIntakeRequestPrefix(request);
    if (!none.ok) throw new Error(none.reason);
    expect(Array.from(none.value.subarray(-4))).toEqual([0, 0, 0, 0]);
  });

  it("refuses an oversized password, a bad mode, a bad page bound or an unknown field", () => {
    expect(encodeIntakeRequestPrefix(request, new Uint8Array(MAX_PASSWORD_BYTES + 1)).ok).toBe(
      false,
    );
    expect(parsePasswordLength(Uint8Array.of(0, 0, 4, 1)).ok).toBe(false);
    expect(parsePasswordLength(Uint8Array.of(0, 0, 1)).ok).toBe(false);
    const line = (v: object) => parseIntakeRequestLine(JSON.stringify(v)).ok;
    expect(line({ ...request, mode: "page" })).toBe(false);
    expect(line({ ...request, maxPages: 0 })).toBe(false);
    expect(line({ ...request, maxPages: 61 })).toBe(false);
    expect(line({ ...request, password: "x" })).toBe(false);
    expect(line({ ...request, requestId: "req_short" })).toBe(false);
    expect(parseIntakeRequestLine("x".repeat(MAX_INTAKE_HEADER_BYTES + 1)).ok).toBe(false);
  });

  const answer: IntakeAnswerHeader = {
    requestId: REQUEST_ID,
    outcome: "ok",
    format: "pdf",
    pageCount: 2,
    encrypted: false,
    textLength: 10,
    partLengths: [1000, 2000],
  };
  const parse = (a: object, r: IntakeRequest = request) => {
    const bytes = encodeIntakeAnswerHeader(a as IntakeAnswerHeader);
    return parseIntakeAnswerHeader(bytes.subarray(0, bytes.byteLength - 1), r);
  };

  it("reads a good answer header and checks it against the request", () => {
    expect(parse(answer)).toEqual({ ok: true, value: answer });
    expect(parse({ ...answer, requestId: `req_${"Z".repeat(22)}` }).ok).toBe(false);
    expect(parse({ ...answer, outcome: "fine" }).ok).toBe(false);
    expect(parse({ ...answer, format: "docx" }).ok).toBe(false);
    expect(parse({ ...answer, text: "page text" }).ok).toBe(false);
  });

  it("refuses lengths outside their bounds and parts that do not fit the call", () => {
    expect(parse({ ...answer, partLengths: [MAX_PART_BYTES + 1, 1], pageCount: 2 }).ok).toBe(false);
    expect(parse({ ...answer, partLengths: [0, 1] }).ok).toBe(false);
    expect(parse({ ...answer, partLengths: [1000], pageCount: 2 }).ok).toBe(false);
    expect(parse({ ...answer, textLength: 2001 }).ok).toBe(false);
    expect(
      parse({
        ...answer,
        pageCount: 5,
        partLengths: [24_000_000, 24_000_000, 24_000_000, 24_000_000, 24_000_000],
      }).ok,
    ).toBe(false);
    expect(parse(answer, { ...request, maxPages: 1 }).ok).toBe(false);
    expect(parse({ ...answer, outcome: "damaged" }).ok).toBe(false);
    expect(parse(answer, { ...request, mode: "intake-inspect" }).ok).toBe(false);
    expect(parse({ ...answer, partLengths: [] }).ok).toBe(false);
    expect(
      parse({ requestId: REQUEST_ID, outcome: "wrong-password", textLength: 0, partLengths: [] })
        .ok,
    ).toBe(true);
    expect(parseIntakeAnswerHeader(Uint8Array.of(0xff, 0xfe), request).ok).toBe(false);
  });
});

describe("SessionLiveness stand-in (CN-DI4)", () => {
  it("answers live for ACTIVE and ended only on a positive read of ENDING or ENDED", async () => {
    const states = { ACTIVE: "live", ENDING: "ended", ENDED: "ended" } as const;
    for (const [state, expected] of Object.entries(states)) {
      const liveness = new SessionLivenessStandIn({
        sessionState: () => state as keyof typeof states,
      });
      expect(await liveness.isLive(SESSION)).toEqual({ ok: true, value: expected });
    }
  });

  it("answers unavailable on any error, a bad ID or no wiring", async () => {
    const failing = new SessionLivenessStandIn({
      sessionState: () => {
        throw new Error("store down");
      },
    });
    expect(await failing.isLive(SESSION)).toEqual({ ok: true, value: "unavailable" });
    expect(await new SessionLivenessStandIn().isLive(SESSION)).toEqual({
      ok: true,
      value: "unavailable",
    });
    const odd = new SessionLivenessStandIn({ sessionState: () => "PAUSED" as never });
    expect(await odd.isLive(SESSION)).toEqual({ ok: true, value: "unavailable" });
    expect(
      await new SessionLivenessStandIn({ sessionState: () => "ENDED" }).isLive("bad" as SessionId),
    ).toEqual({ ok: true, value: "unavailable" });
  });
});

describe("BetaConsentLookup stand-in (CN-DI4)", () => {
  it("answers null with no source, and the source's consent when given", async () => {
    expect(await new BetaConsentLookupStandIn().betaConsentFor(SESSION)).toEqual({
      ok: true,
      value: null,
    });
    const consent = `bcn_${"F".repeat(22)}` as BetaConsentId;
    const lookup = new BetaConsentLookupStandIn((sid) => (sid === SESSION ? consent : undefined));
    expect(await lookup.betaConsentFor(SESSION)).toEqual({ ok: true, value: consent });
    expect(await lookup.betaConsentFor(`ses_${"G".repeat(22)}` as SessionId)).toEqual({
      ok: true,
      value: null,
    });
  });

  it("refuses a malformed session ID", async () => {
    const answer = await new BetaConsentLookupStandIn().betaConsentFor("x" as SessionId);
    expect(answer.ok ? "OK" : answer.error.code).toBe("VALIDATION_FAILED");
  });
});

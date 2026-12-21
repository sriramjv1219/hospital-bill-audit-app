// Contract tests for document-intake's Group 3 changes (code-generation Step 40; CN-DI2):
// `recordReadResults` replacing `recordPageQuality`, `skipReupload` and its C1 route, the page
// prompts' new fields and kinds, the password as bytes or a string, and PASSWORD_WRONG with
// `attemptsLeft`. Synthetic values only.
import type { PageId, SessionId } from "@/contracts/types/ids";
import { fail, failPasswordWrong } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { mapFailure } from "@/contracts/server/routes/errorResponse";
import {
  MAX_PASSWORD_BYTES,
  RECORDED_READ_STATES,
  RecordReadResultsInput,
  SkipReuploadInput,
  UnlockPdfInput,
} from "@/contracts/server/schemas/operations";
import { parseInput } from "@/contracts/server/schemas/parse";
import { Checklist, PAGE_PROMPT_KINDS, PagePrompt } from "@/contracts/server/schemas/shapes";
import { DocumentIntakeStandIn } from "@/contracts/standins/documentIntake";
import { FAMILY_API } from "@/contracts/standins/familyApi";
import { TempFileStore } from "@/contracts/server/store/tempFileStore";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const SESSION = `ses_${"A".repeat(22)}` as SessionId;
const PAGE = `pag_${"P".repeat(22)}` as PageId;
const FILE = `fil_${"F".repeat(22)}`;
const DOC = `doc_${"D".repeat(22)}`;

function code(schema: Parameters<typeof parseInput>[0], value: unknown): string {
  const result = parseInput(schema, value);
  return result.ok ? "OK" : result.error.code;
}

describe("recordReadResults input (W9, BR7.1)", () => {
  const read = {
    sessionId: SESSION,
    pageId: PAGE,
    readState: "read",
    legibility: 0.92,
    pageOfPage: { current: 2, total: 7 },
    contentFound: true,
    printedTitle: "FINAL BILL",
  };

  it("accepts a read, an unreadable and a failed page", () => {
    expect(RECORDED_READ_STATES).toEqual(["read", "unreadable", "failed"]);
    expect(code(RecordReadResultsInput, read)).toBe("OK");
    expect(
      code(RecordReadResultsInput, { sessionId: SESSION, pageId: PAGE, readState: "unreadable" }),
    ).toBe("OK");
    expect(
      code(RecordReadResultsInput, { sessionId: SESSION, pageId: PAGE, readState: "failed" }),
    ).toBe("OK");
  });

  it("refuses a failed page that carries a reading", () => {
    for (const extra of [
      { legibility: 0.2 },
      { pageOfPage: { current: 1 } },
      { contentFound: false },
      { printedTitle: "X" },
    ]) {
      expect(
        code(RecordReadResultsInput, {
          sessionId: SESSION,
          pageId: PAGE,
          readState: "failed",
          ...extra,
        }),
      ).toBe("VALIDATION_FAILED");
    }
  });

  it("refuses unknown fields, the waiting state and out-of-range values", () => {
    expect(code(RecordReadResultsInput, { ...read, pageText: "x" })).toBe("VALIDATION_FAILED");
    expect(code(RecordReadResultsInput, { ...read, readState: "waiting" })).toBe(
      "VALIDATION_FAILED",
    );
    expect(code(RecordReadResultsInput, { ...read, legibility: 1.2 })).toBe("VALIDATION_FAILED");
    expect(code(RecordReadResultsInput, { ...read, pageOfPage: { current: 0 } })).toBe(
      "VALIDATION_FAILED",
    );
    expect(code(RecordReadResultsInput, { ...read, printedTitle: "x".repeat(81) })).toBe(
      "VALIDATION_FAILED",
    );
    expect(code(RecordReadResultsInput, { ...read, pageId: FILE })).toBe("VALIDATION_FAILED");
  });

  it("names recordPageQuality nowhere in the C8 operations any more", () => {
    const stand = new DocumentIntakeStandIn({ tempFiles: {} as TempFileStore });
    expect("recordPageQuality" in stand).toBe(false);
    expect(typeof stand.recordReadResults).toBe("function");
  });
});

describe("skipReupload input and route (BR7.7)", () => {
  it("takes the session and the page, strictly", () => {
    expect(code(SkipReuploadInput, { sessionId: SESSION, pageId: PAGE })).toBe("OK");
    expect(code(SkipReuploadInput, { sessionId: SESSION, pageId: PAGE, fileId: FILE })).toBe(
      "VALIDATION_FAILED",
    );
    expect(code(SkipReuploadInput, { sessionId: SESSION, pageId: FILE })).toBe("VALIDATION_FAILED");
  });

  it("is the C1 route POST /pages/{pageId}/skip, state-changing and built", () => {
    const route = FAMILY_API["/pages/{pageId}/skip"].POST;
    expect(route.doc).toMatchObject({ implemented: true, changesState: true, gates: "all" });
    expect(route.doc.errors).toEqual(expect.arrayContaining(["NOT_FOUND", "RATE_LIMITED"]));
  });
});

describe("unlockPdf password (NFR7.5; security-design section 10)", () => {
  const base = { sessionId: SESSION, fileId: FILE };

  it("accepts the password as bytes, as the C1 route passes it, or as a string", () => {
    expect(code(UnlockPdfInput, { ...base, password: Uint8Array.of(0x61, 0x62) })).toBe("OK");
    expect(code(UnlockPdfInput, { ...base, password: "synthetic-pw" })).toBe("OK");
  });

  it("refuses an empty password and one over 1,024 UTF-8 bytes", () => {
    expect(MAX_PASSWORD_BYTES).toBe(1024);
    expect(code(UnlockPdfInput, { ...base, password: "" })).toBe("VALIDATION_FAILED");
    expect(code(UnlockPdfInput, { ...base, password: new Uint8Array(0) })).toBe(
      "VALIDATION_FAILED",
    );
    expect(code(UnlockPdfInput, { ...base, password: new Uint8Array(1024) })).toBe("OK");
    expect(code(UnlockPdfInput, { ...base, password: new Uint8Array(1025) })).toBe(
      "VALIDATION_FAILED",
    );
    // 342 three-byte characters are 1,026 UTF-8 bytes though only 342 characters.
    expect(code(UnlockPdfInput, { ...base, password: "€".repeat(342) })).toBe("VALIDATION_FAILED");
    expect(code(UnlockPdfInput, { ...base, password: "€".repeat(341) })).toBe("OK");
  });

  it("keeps the bytes it was given, so the caller can overwrite them", () => {
    const password = Uint8Array.of(1, 2, 3);
    const parsed = parseInput(UnlockPdfInput, { ...base, password });
    expect(parsed.ok && parsed.value.password).toBe(password);
  });

  it("answers PASSWORD_WRONG as 422 with attemptsLeft and nothing of the password", () => {
    const mapped = mapFailure(failPasswordWrong("wrong password", 3).error);
    expect(mapped.status).toBe(422);
    expect(mapped.body).toMatchObject({ code: "PASSWORD_WRONG", attemptsLeft: 3 });
    expect(JSON.stringify(mapped.body)).not.toContain("wrong password");
    const used = mapFailure(fail("PASSWORD_ATTEMPTS_USED", "used").error);
    expect(used.status).toBe(422);
    expect(used.body).not.toHaveProperty("attemptsLeft");
  });
});

describe("page prompts (W13 step 4, BR7.5; CN-DI2)", () => {
  const prompt = { documentId: DOC, prompt: "missing-page", missingPageNumbers: [3] };

  it("adds read-failed and confirm-type to the kinds", () => {
    expect(PAGE_PROMPT_KINDS).toEqual(
      expect.arrayContaining([
        "unreadable",
        "read-failed",
        "missing-page",
        "out-of-order",
        "not-a-hospital-document",
        "confirm-type",
        "duplicate-page",
        "summary-bill",
      ]),
    );
    expect(PAGE_PROMPT_KINDS).toHaveLength(8);
  });

  it("names the document always; the file, page and page number only where they apply", () => {
    expect(code(PagePrompt, prompt)).toBe("OK");
    expect(code(PagePrompt, { documentId: DOC, prompt: "confirm-type" })).toBe("OK");
    expect(
      code(PagePrompt, {
        documentId: DOC,
        fileId: FILE,
        pageId: PAGE,
        pageNumber: 4,
        prompt: "unreadable",
      }),
    ).toBe("OK");
    expect(
      code(PagePrompt, { documentId: DOC, prompt: "out-of-order", orderUsed: [1, 2, 3, 4] }),
    ).toBe("OK");
    expect(code(PagePrompt, { fileId: FILE, pageNumber: 1, prompt: "unreadable" })).toBe(
      "VALIDATION_FAILED",
    );
  });

  it("refuses unknown kinds, unknown fields, empty number lists and text", () => {
    expect(code(PagePrompt, { ...prompt, prompt: "blurred" })).toBe("VALIDATION_FAILED");
    expect(code(PagePrompt, { ...prompt, title: "FINAL BILL" })).toBe("VALIDATION_FAILED");
    expect(code(PagePrompt, { ...prompt, missingPageNumbers: [] })).toBe("VALIDATION_FAILED");
    expect(code(PagePrompt, { ...prompt, missingPageNumbers: [0] })).toBe("VALIDATION_FAILED");
    expect(code(PagePrompt, { ...prompt, pageNumber: 0 })).toBe("VALIDATION_FAILED");
  });

  it("is what the checklist answer carries", () => {
    const checklist = {
      billStage: "at-discharge",
      present: [],
      missing: ["final-bill"],
      optional: [],
      pagePrompts: [prompt, { documentId: DOC, prompt: "confirm-type" }],
    };
    expect(code(Checklist, checklist)).toBe("OK");
    expect(code(Checklist, { ...checklist, pagePrompts: [{ fileId: FILE }] })).toBe(
      "VALIDATION_FAILED",
    );
  });
});

describe("the contracts stand-in's Group 3 operations", () => {
  let root: string;
  let standIn: DocumentIntakeStandIn;

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), "di-g3-"));
    standIn = new DocumentIntakeStandIn({ tempFiles: new TempFileStore(root) });
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("answers NOT_FOUND for a result or a skip of a page it does not hold", async () => {
    const pageId = newId("PageId");
    const recorded = await standIn.recordReadResults({
      sessionId: SESSION,
      pageId,
      readState: "read",
    });
    expect(!recorded.ok && recorded.error.code).toBe("NOT_FOUND");
    const skipped = await standIn.skipReupload({ sessionId: SESSION, pageId });
    expect(!skipped.ok && skipped.error.code).toBe("NOT_FOUND");
  });

  it("refuses a malformed result as VALIDATION_FAILED", async () => {
    const answer = await standIn.recordReadResults({
      sessionId: SESSION,
      pageId: PAGE,
      readState: "failed",
      legibility: 0.3,
    });
    expect(!answer.ok && answer.error.code).toBe("VALIDATION_FAILED");
  });
});

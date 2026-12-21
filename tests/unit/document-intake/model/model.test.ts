// Data model tests for document-intake Group 1 (code-generation Step 6): transitions, limits,
// magic bytes, document placement and the key bounds. Synthetic values only.
import { UPLOAD_STATES } from "@/contracts/server/schemas/operations";
import type { DocumentId, FileId, PageId, SessionId } from "@/contracts/types/ids";
import { answerByState } from "@/units/document-intake/model/answers";
import { detectFormat } from "@/units/document-intake/model/formats";
import {
  checkFileLimit,
  checkFileSize,
  checkPageLimit,
  countsTowardFiles,
  maxPagesFor,
  MAX_FILE_BYTES,
} from "@/units/document-intake/model/limits";
import { placeFile, positionInDocument } from "@/units/document-intake/model/placement";
import {
  INTAKE_FILE_FIELDS,
  newFileRecord,
  type IntakeFile,
  type UploadState,
} from "@/units/document-intake/model/records";
import { canTransition, TRANSITIONS } from "@/units/document-intake/model/states";
import {
  allKeysOf,
  chunkKey,
  chunkKeys,
  originalKey,
  parseKey,
  partKey,
  sessionPrefix,
} from "@/units/document-intake/files/keys";

const SESSION = `ses_${"A".repeat(22)}` as SessionId;
const OTHER_SESSION = `ses_${"Z".repeat(22)}` as SessionId;
const fileId = (n: number) => `fil_${String(n).padStart(22, "0")}` as FileId;
const docId = (n: number) => `doc_${String(n).padStart(22, "0")}` as DocumentId;
const PAGE = `pag_${"P".repeat(22)}` as PageId;

function file(seq: number, over: Partial<IntakeFile> = {}): IntakeFile {
  return {
    ...newFileRecord({
      fileId: fileId(seq),
      sessionId: SESSION,
      groupingKey: "g1",
      announceSeq: seq,
      sizeBytes: 1000,
      sha256: "a".repeat(64),
      chunkSize: 4_194_304,
      now: 0,
    }),
    ...over,
  };
}

const bytes = (...values: number[]) => Uint8Array.from(values);
const text = (s: string) => new TextEncoder().encode(s);

describe("file states and transitions (functional-spec.md section 6)", () => {
  const allowed: [UploadState, UploadState][] = [
    ["announced", "receiving"],
    ["announced", "refused"],
    ["receiving", "announced"],
    ["receiving", "splitting"],
    ["splitting", "locked"],
    ["splitting", "complete"],
    ["splitting", "refused"],
    ["splitting", "receiving"],
    ["locked", "splitting"],
    ["complete", "released"],
    ["complete", "refused"],
    ["released", "removed"],
    ["refused", "removed"],
    ["locked", "removed"],
  ];

  it.each(allowed)("allows %s to %s", (from, to) => {
    expect(canTransition(from, to)).toBe(true);
  });

  it("refuses every transition not drawn", () => {
    const drawn = new Set(
      Object.entries(TRANSITIONS).flatMap(([f, ts]) => ts.map((t) => `${f}>${t}`)),
    );
    let refused = 0;
    for (const from of UPLOAD_STATES) {
      for (const to of UPLOAD_STATES) {
        if (drawn.has(`${from}>${to}`)) continue;
        expect(canTransition(from, to)).toBe(false);
        refused += 1;
      }
    }
    expect(refused).toBeGreaterThan(40);
    expect(canTransition("removed", "announced")).toBe(false);
    expect(canTransition("released", "complete")).toBe(false);
    expect(canTransition("refused", "receiving")).toBe(false);
    expect(canTransition("splitting", "removed")).toBe(false);
  });
});

describe("answers by state (BR3.10)", () => {
  it("runs, waits or answers completeFile by state", () => {
    expect(answerByState("completeFile", file(1)).kind).toBe("run");
    expect(answerByState("completeFile", file(1, { uploadState: "splitting" })).kind).toBe("wait");
    expect(answerByState("completeFile", file(1, { uploadState: "released" })).kind).toBe("done");
    const locked = answerByState("completeFile", file(1, { uploadState: "locked" }));
    expect(locked.kind === "refuse" && locked.failure.error.code).toBe("PASSWORD_REQUIRED");
    const refused = answerByState(
      "completeFile",
      file(1, { uploadState: "refused", refusalCode: "LIMIT_PAGES" }),
    );
    expect(refused.kind === "refuse" && refused.failure.error).toMatchObject({
      code: "LIMIT_PAGES",
      limit: 60,
    });
    const removed = answerByState("completeFile", file(1, { uploadState: "removed" }));
    expect(removed.kind === "refuse" && removed.failure.error.code).toBe("NOT_FOUND");
  });

  it("answers unlockPdf and removeFile by state", () => {
    expect(answerByState("unlockPdf", file(1, { uploadState: "locked" })).kind).toBe("run");
    const used = answerByState(
      "unlockPdf",
      file(1, { uploadState: "refused", refusalCode: "PASSWORD_ATTEMPTS_USED" }),
    );
    expect(used.kind === "refuse" && used.failure.error.code).toBe("PASSWORD_ATTEMPTS_USED");
    expect(answerByState("unlockPdf", file(1, { uploadState: "complete" })).kind).toBe("done");
    const early = answerByState("unlockPdf", file(1));
    expect(early.kind === "refuse" && early.failure.error.code).toBe("VALIDATION_FAILED");
    expect(answerByState("removeFile", file(1, { uploadState: "splitting" })).kind).toBe("wait");
    expect(answerByState("removeFile", file(1, { uploadState: "removed" })).kind).toBe("done");
    expect(answerByState("removeFile", file(1, { uploadState: "refused" })).kind).toBe("run");
  });
});

describe("limits (BR2.1 to BR2.4)", () => {
  const many = (n: number, over: Partial<IntakeFile> = {}) =>
    Array.from({ length: n }, (_, i) => file(i + 1, over));

  it("allows the 20th file and refuses the 21st with LIMIT_FILES and limit 20", () => {
    expect(checkFileLimit(many(19))).toBeUndefined();
    expect(checkFileLimit(many(20))?.error).toMatchObject({ code: "LIMIT_FILES", limit: 20 });
    expect(checkFileLimit(many(21))?.error.code).toBe("LIMIT_FILES");
  });

  it("counts released files but not removed, refused or replacement files", () => {
    const files = [
      ...many(17),
      file(30, { uploadState: "released" }),
      file(31, { uploadState: "removed" }),
      file(32, { uploadState: "refused", refusalCode: "FILE_DAMAGED" }),
      file(33, { replacesPageId: PAGE }),
    ];
    expect(files.filter(countsTowardFiles)).toHaveLength(18);
    expect(checkFileLimit(files)).toBeUndefined();
  });

  it("accepts 25,000,000 bytes and refuses 25,000,001 with its limit", () => {
    expect(checkFileSize(MAX_FILE_BYTES)).toBeUndefined();
    expect(checkFileSize(MAX_FILE_BYTES + 1)?.error).toMatchObject({
      code: "LIMIT_FILE_SIZE",
      limit: 25_000_000,
    });
  });

  it("accepts 55 + 5 pages and refuses 55 + 10 with LIMIT_PAGES and limit 60", () => {
    const others = [file(1, { pageCount: 50, uploadState: "complete" }), file(2, { pageCount: 5 })];
    expect(checkPageLimit(others, 5)).toBeUndefined();
    expect(checkPageLimit(others, 10)?.error).toMatchObject({ code: "LIMIT_PAGES", limit: 60 });
  });

  it("leaves refused, removed and replacement pages out of the page count", () => {
    const others = [
      file(1, { pageCount: 55, uploadState: "released" }),
      file(2, { pageCount: 30, uploadState: "removed" }),
      file(3, { pageCount: 30, uploadState: "refused", refusalCode: "LIMIT_PAGES" }),
      file(4, { pageCount: 1, replacesPageId: PAGE }),
    ];
    expect(checkPageLimit(others, 5)).toBeUndefined();
    expect(checkPageLimit(others, 6)?.error.code).toBe("LIMIT_PAGES");
    expect(maxPagesFor(file(5, { replacesPageId: PAGE }))).toBe(1);
    expect(maxPagesFor(file(5))).toBe(60);
  });
});

describe("formats by magic bytes (BR3.5)", () => {
  it.each([
    ["pdf", text("%PDF-1.7\n")],
    ["jpeg", bytes(0xff, 0xd8, 0xff, 0xe0, 0, 0x10)],
    ["png", bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0)],
    ["webp", text("RIFF\x10\x00\x00\x00WEBPVP8 ")],
  ])("recognises %s", (format, first) => {
    expect(detectFormat(first)).toBe(format);
  });

  it("finds %PDF- within the first 1,024 bytes but not after", () => {
    const late = new Uint8Array(2000).fill(0x20);
    late.set(text("%PDF-1.4"), 1000);
    expect(detectFormat(late)).toBe("pdf");
    const tooLate = new Uint8Array(2000).fill(0x20);
    tooLate.set(text("%PDF-1.4"), 1020);
    expect(detectFormat(tooLate)).toBeUndefined();
  });

  it("recognises HEIC by its major or a compatible brand, and refuses another ftyp", () => {
    const box = (major: string, compat: string[]) => {
      const size = 16 + 4 * compat.length;
      const out = new Uint8Array(size + 8);
      new DataView(out.buffer).setUint32(0, size);
      out.set(text(`ftyp${major}`), 4);
      compat.forEach((b, i) => out.set(text(b), 16 + 4 * i));
      return out;
    };
    expect(detectFormat(box("heic", []))).toBe("heic");
    expect(detectFormat(box("abcd", ["mif1"]))).toBe("heic");
    expect(detectFormat(box("isom", ["mp41", "avc1"]))).toBeUndefined();
  });

  it("refuses a renamed .docx, a ZIP, plain text and an empty start", () => {
    const zip = bytes(0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0);
    const docx = new Uint8Array(1200);
    docx.set(zip, 0);
    docx.set(text("word/document.xml"), 30);
    expect(detectFormat(zip)).toBeUndefined();
    expect(detectFormat(docx)).toBeUndefined();
    expect(detectFormat(text("FINAL BILL synthetic"))).toBeUndefined();
    expect(detectFormat(new Uint8Array(0))).toBeUndefined();
    expect(detectFormat(text("RIFF\x10\x00\x00\x00WAVE"))).toBeUndefined();
  });
});

describe("document placement (BR4.1, BR4.2, BR7.4)", () => {
  it("gives a PDF its own document whatever its grouping key", () => {
    const documents = [{ documentId: docId(1), groupingKey: "g1", kind: "photos" as const }];
    expect(placeFile(file(1), "pdf", documents)).toEqual({ kind: "new", documentKind: "pdf" });
  });

  it("puts a photo into its grouping key's photo document, or a new one", () => {
    const documents = [
      { documentId: docId(1), groupingKey: "g1", kind: "pdf" as const },
      { documentId: docId(2), groupingKey: "g1", kind: "photos" as const },
    ];
    expect(placeFile(file(1), "jpeg", documents)).toEqual({
      kind: "existing",
      documentId: docId(2),
    });
    expect(placeFile(file(2, { groupingKey: "g2" }), "png", documents)).toEqual({
      kind: "new",
      documentKind: "photos",
    });
  });

  it("puts a replacement into the replaced page's document and never starts one", () => {
    expect(placeFile(file(9, { replacesPageId: PAGE }), "jpeg", [], docId(7))).toEqual({
      kind: "existing",
      documentId: docId(7),
    });
    expect(() => placeFile(file(9, { replacesPageId: PAGE }), "jpeg", [])).toThrow();
  });

  it("orders photos by announce sequence even when first chunks arrive out of order", () => {
    // Announced 1, 2, 3; their first chunks arrived 3, 1, 2, so they joined in that order.
    const joined = [
      file(3, { documentId: docId(1) }),
      file(1, { documentId: docId(1) }),
      file(2, { documentId: docId(1) }),
    ];
    const positions = joined.map((f) => positionInDocument(f, joined, "photos"));
    expect(positions).toEqual([3, 1, 2]);
    const withRemoved = [...joined, file(0, { documentId: docId(1), uploadState: "removed" })];
    expect(positionInDocument(joined[1], withRemoved, "photos")).toBe(1);
    expect(positionInDocument(file(4, { documentId: docId(2) }), [], "pdf")).toBe(1);
    expect(positionInDocument(file(5), joined, "photos")).toBeUndefined();
    expect(
      positionInDocument(
        file(6, { documentId: docId(1), replacesPageId: PAGE }),
        joined,
        "photos",
        2,
      ),
    ).toBe(2);
  });
});

describe("key layout and bounds (security-design section 1)", () => {
  const f = fileId(1);

  it("builds the three key kinds inside the file's own folder", () => {
    expect(chunkKey(SESSION, f, 0, 6)).toBe(`intake/${SESSION}/${f}/c/0`);
    expect(originalKey(SESSION, f)).toBe(`intake/${SESSION}/${f}/o`);
    expect(partKey(SESSION, f, 5, 60)).toBe(`intake/${SESSION}/${f}/a5/p60`);
    expect(chunkKeys(SESSION, f, 3)).toHaveLength(3);
    expect(sessionPrefix(SESSION)).toBe(`intake/${SESSION}/`);
    expect(allKeysOf(SESSION, f, 6)).toHaveLength(6 + 1 + 5 * 60);
  });

  it("refuses chunk, attempt and part numbers outside their bounds and foreign IDs", () => {
    expect(() => chunkKey(SESSION, f, 3, 3)).toThrow(RangeError);
    expect(() => chunkKey(SESSION, f, -1, 3)).toThrow(RangeError);
    expect(() => chunkKey(SESSION, f, 0, 7)).toThrow(RangeError);
    expect(() => partKey(SESSION, f, 0, 1)).toThrow(RangeError);
    expect(() => partKey(SESSION, f, 6, 1)).toThrow(RangeError);
    expect(() => partKey(SESSION, f, 1, 61)).toThrow(RangeError);
    expect(() => partKey(SESSION, f, 1, 1.5)).toThrow(RangeError);
    expect(() => originalKey("../x" as SessionId, f)).toThrow(RangeError);
    expect(() => originalKey(SESSION, "fil_../../o" as FileId)).toThrow(RangeError);
  });

  it("parses its own keys and nothing else", () => {
    expect(parseKey(partKey(OTHER_SESSION, f, 2, 7))).toEqual({
      sessionId: OTHER_SESSION,
      fileId: f,
      kind: "part",
    });
    expect(parseKey(originalKey(SESSION, f))?.kind).toBe("original");
    expect(parseKey(chunkKey(SESSION, f, 5, 6))?.kind).toBe("chunk");
    expect(parseKey(`intake/${SESSION}/${f}/a1/p0`)).toBeUndefined();
    expect(parseKey(`intake/${SESSION}/${f}/a6/p1`)).toBeUndefined();
    expect(parseKey(`intake/${SESSION}/${f}/name.pdf`)).toBeUndefined();
    expect(parseKey(`other/${SESSION}/${f}/o`)).toBeUndefined();
  });
});

describe("fields kept per file (BR1.2)", () => {
  it("keeps exactly the listed fields and never a name, media type, password, title or text", () => {
    const record = newFileRecord({
      fileId: fileId(1),
      sessionId: SESSION,
      groupingKey: "g1",
      announceSeq: 1,
      sizeBytes: 9_000_000,
      sha256: "b".repeat(64),
      chunkSize: 4_194_304,
      replacesPageId: PAGE,
      now: 5,
    });
    for (const key of Object.keys(record)) expect(INTAKE_FILE_FIELDS).toContain(key);
    for (const banned of ["fileName", "mediaType", "password", "title", "text", "pageText"]) {
      expect(INTAKE_FILE_FIELDS).not.toContain(banned);
    }
    expect(record).toMatchObject({
      uploadState: "announced",
      documentType: "unclassified-bill",
      typeSource: "none",
      chunkCount: 3,
      splitAttempt: 0,
      replacesPageId: PAGE,
    });
  });
});

// Step 8: the reader program's modules in Jest (security-design.md section 2; TS-2, TS-8, NFR7.5).
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import {
  decodeAnswer,
  encodeRequest,
  FrameReader as WorkerFrames,
  isHealthyHello,
} from "@/units/bill-analysis/reading/channel";
import {
  decodeRequest,
  encodeAnswer,
  FrameReader as ReaderFrames,
  MAX_FRAME_BYTES,
} from "@/reader/src/channel.ts";
import { reportCode } from "@/reader/src/errors.ts";
import { cellsOf, layoutPage, rowsOf, type Token } from "@/reader/src/layout.ts";
import { legibilityOf, tokensFromWords, wordsOf } from "@/reader/src/ocr.ts";
import { imageSize, pageKind } from "@/reader/src/pageKind.ts";
import { hasTextLayer, tokensFromTextItems } from "@/reader/src/pdfText.ts";
import { handlePage, type ReaderVersions } from "@/reader/src/reader.ts";
import {
  packageDir,
  readLock,
  socketBlocked,
  socketTarget,
  verifyLock,
} from "@/reader/src/selfCheck.ts";
import { createTempArea } from "@/reader/src/tempDir.ts";
import type { Engines } from "@/reader/src/engines.types.ts";
import { lockedFiles } from "@/scripts/lib/reader-lock.mjs";
import { loadApprovedReaders } from "@/units/bill-analysis/reading/approvedReaders";
import { REPO_ROOT, pageBytes } from "../helpers";

const LOCK_PATH = path.join(REPO_ROOT, "reader/reader-image.lock.json");
const READER_SRC = path.join(REPO_ROOT, "reader/src");

describe("reader channel: worker and reader sides agree", () => {
  it("carries a request from the worker to the reader, in pieces", () => {
    const page = new Uint8Array([0x25, 0x50, 0x44, 0x46, 1, 2, 3]);
    const frame = encodeRequest({ pageNumber: 4, documentType: "final-bill", pageImage: page });
    const frames = new ReaderFrames();
    expect(frames.push(frame.subarray(0, 5))).toEqual([]);
    const [payload] = frames.push(frame.subarray(5)) as Buffer[];
    expect(decodeRequest(payload)).toEqual({
      pageNumber: 4,
      documentType: "final-bill",
      pageImage: page,
    });
  });

  it("carries answers from the reader to the worker", () => {
    const frames = new WorkerFrames();
    const both = Buffer.concat([
      encodeAnswer({ type: "hello", lockVerified: true, socketBlocked: true }),
      encodeAnswer({ ok: true }),
    ]);
    const payloads = frames.push(both) as Buffer[];
    expect(payloads.map((p) => decodeAnswer(p))).toEqual([
      { type: "hello", lockVerified: true, socketBlocked: true },
      { ok: true },
    ]);
    expect(isHealthyHello(decodeAnswer(payloads[0]) as Record<string, unknown>)).toBe(true);
    expect(isHealthyHello({ type: "hello", lockVerified: true, socketBlocked: false })).toBe(false);
  });

  it("treats an oversized frame, a non-object answer and a bad request as malformed", () => {
    const huge = Buffer.alloc(4);
    huge.writeUInt32BE(MAX_FRAME_BYTES + 1, 0);
    expect(new ReaderFrames().push(huge)).toBe("malformed");
    const worker = new WorkerFrames();
    expect(worker.push(huge)).toBe("malformed");
    expect(worker.push(Buffer.alloc(1))).toBe("malformed");
    expect(decodeAnswer(Buffer.from("[1,2]"))).toBe("malformed");
    expect(decodeAnswer(Buffer.from("not json"))).toBe("malformed");
    const badHeader = Buffer.alloc(8);
    badHeader.writeUInt32BE(4, 0);
    expect(decodeRequest(badHeader)).toBeUndefined();
    const header = Buffer.from(JSON.stringify({ pageNumber: 0, documentType: "x" }));
    const bad = Buffer.concat([Buffer.from([0, 0, 0, header.length]), header]);
    expect(decodeRequest(bad)).toBeUndefined();
  });
});

const tok = (text: string, x: number, y: number, confidence = 1, h = 10): Token => ({
  text,
  x,
  y,
  w: text.length * 5,
  h,
  confidence,
});

describe("layout: rows, cells and fields", () => {
  it("keeps a row together across a slightly askew photo", () => {
    const rows = rowsOf([
      tok("Room", 10, 100),
      tok("charges", 40, 102),
      tok("7,500.00", 400, 108),
      tok("Next", 10, 130),
    ]);
    expect(rows.map((r) => r.map((t) => t.text))).toEqual([
      ["Room", "charges", "7,500.00"],
      ["Next"],
    ]);
  });

  it("joins words into cells and splits at column gaps", () => {
    const cells = cellsOf([tok("Room", 10, 100), tok("charges", 40, 100), tok("3", 300, 100)]);
    expect(cells.map((c) => c.text)).toEqual(["Room charges", "3"]);
  });

  it("reads headings, lines, totals, labelled fields and the page marker", () => {
    const tokens = [
      tok("Bill No: SYN-1", 10, 10),
      tok("Diagnosis: Synthetic", 300, 10),
      tok("Code", 10, 40),
      tok("Description", 60, 40),
      tok("Qty", 300, 40),
      tok("Amount", 400, 40),
      tok("RM1", 10, 60),
      tok("Room", 60, 60),
      tok("3", 300, 60),
      tok("7,500.00", 400, 60),
      tok("Net Payable", 250, 80),
      tok("7,500.00", 400, 80),
      tok("Page 1 of 2", 400, 100),
      tok("SYNTHETIC TITLE", 10, 120),
    ];
    const result = layoutPage(tokens, { width: 600, height: 800, pageNumber: 2 });
    expect(result.headerFields.map((v) => [v.field, v.text])).toEqual([["billNumber", "SYN-1"]]);
    expect(result.dischargeSummaryFields.map((v) => [v.field, v.text])).toEqual([
      ["diagnosis", "Synthetic"],
    ]);
    expect(result.lineItems[0].cells.map((c) => [c.field, c.text])).toEqual([
      ["code", "RM1"],
      ["description", "Room"],
      ["quantity", "3"],
      ["net", "7,500.00"],
    ]);
    expect(result.totals.map((v) => [v.field, v.text])).toEqual([["patientPayable", "7,500.00"]]);
    expect(result.pageOfPage).toEqual({ current: 1, total: 2 });
    expect(result.lineItems[0].position.page).toBe(2);
  });

  it("reports a barely legible OCR line as unread instead of guessing it", () => {
    const tokens = [
      tok("Code", 10, 40),
      tok("Description", 60, 40),
      tok("Amount", 400, 40),
      tok("XX", 10, 60, 0.1),
      tok("140.00", 400, 60, 0.2),
    ];
    const result = layoutPage(tokens, { width: 600, height: 800, pageNumber: 1, unreadBelow: 0.3 });
    expect(result.lineItems).toEqual([]);
    expect(result.unreadLines).toHaveLength(1);
  });
});

describe("text layer and OCR tokens", () => {
  it("turns pdf.js items into tokens with confidence 1, y growing down", () => {
    const tokens = tokensFromTextItems(
      [
        { str: "Total", transform: [9, 0, 0, 9, 36, 800], width: 20, height: 9 },
        { str: " ", transform: [9, 0, 0, 9, 0, 0], width: 1, height: 9 },
      ],
      842,
    );
    expect(tokens).toEqual([{ text: "Total", x: 36, y: 33, w: 20, h: 9, confidence: 1 }]);
    expect(hasTextLayer(tokens)).toBe(true);
    expect(hasTextLayer([])).toBe(false);
  });

  it("collects OCR words and scales their confidence", () => {
    const data = {
      blocks: [
        {
          paragraphs: [
            {
              lines: [
                {
                  words: [
                    { text: "Room", confidence: 80, bbox: { x0: 1, y0: 2, x1: 11, y1: 12 } },
                    { text: " ", confidence: 0, bbox: { x0: 0, y0: 0, x1: 0, y1: 0 } },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    const tokens = tokensFromWords(wordsOf(data));
    expect(tokens).toEqual([{ text: "Room", x: 1, y: 2, w: 10, h: 10, confidence: 0.8 }]);
    expect(legibilityOf(tokens)).toBe(0.8);
    expect(legibilityOf([])).toBe(0);
    expect(wordsOf(null)).toEqual([]);
  });

  it("knows a page by its leading bytes and an image's size by its header", async () => {
    const png = await pageBytes("photo-final-bill-p1");
    expect(pageKind(png)).toBe("image");
    expect(imageSize(png)).toEqual({ width: 1240, height: 1754 });
    expect(pageKind(await pageBytes("final-bill-p1"))).toBe("pdf");
    expect(pageKind(new TextEncoder().encode("hello"))).toBeUndefined();
    const jpeg = new Uint8Array([
      0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x20, 0x00, 0x40, 0, 0, 0,
    ]);
    expect(imageSize(jpeg)).toEqual({ width: 64, height: 32 });
    expect(imageSize(new Uint8Array([1, 2]))).toBeUndefined();
  });
});

describe("start-up self-check (TS-8, NFR7.5)", () => {
  it("passes with the committed lock and the installed packages", () => {
    const lock = readLock(LOCK_PATH);
    expect(lock).toBeDefined();
    expect(verifyLock(lock!, READER_SRC)).toBe(true);
  });

  it("fails on a changed model file and on a missing package", () => {
    const lock = readLock(LOCK_PATH)!;
    const changed = {
      ...lock,
      files: lock.files.map((f, i) => (i === 0 ? { ...f, sha256: "0".repeat(64) } : f)),
    };
    expect(verifyLock(changed, READER_SRC)).toBe(false);
    const missing = {
      ...lock,
      files: [{ package: "no-such-package", path: "x.js", sha256: "0".repeat(64) }],
    };
    expect(verifyLock(missing, READER_SRC)).toBe(false);
    const escape = { ...lock, files: [{ ...lock.files[0], path: "../../package.json" }] };
    expect(verifyLock(escape, READER_SRC)).toBe(false);
    expect(packageDir(os.tmpdir(), "pdfjs-dist")).toBeUndefined();
  });

  it("refuses a malformed lock file", () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "hbc-lock-"));
    try {
      writeFileSync(
        path.join(dir, "lock.json"),
        JSON.stringify({
          schemaVersion: 1,
          readers: [],
          files: [{ package: "x", path: "y", sha256: "short" }],
        }),
      );
      expect(readLock(path.join(dir, "lock.json"))).toBeUndefined();
      expect(readLock(path.join(dir, "absent.json"))).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps the lock's pinned files equal to the installed packages", async () => {
    const lock = JSON.parse(readFileSync(LOCK_PATH, "utf8"));
    expect(await lockedFiles(path.join(REPO_ROOT, "node_modules"))).toEqual(lock.files);
  });

  it("pins the same reader versions as the approved-reader list", () => {
    const lock = JSON.parse(readFileSync(LOCK_PATH, "utf8"));
    const approved = loadApprovedReaders();
    if (!approved.ok) throw new Error("approved list invalid");
    for (const reader of [...lock.readers, lock.trial.paddleocr]) {
      expect(approved.value.readers.find((r) => r.name === reader.name)?.version).toBe(
        reader.version,
      );
    }
  });

  it("finds a reachable socket (the check fails) and a closed one (the check passes)", async () => {
    const server = net.createServer((s) => s.end());
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as net.AddressInfo;
    try {
      expect(await socketBlocked({ host: "127.0.0.1", port })).toBe(false);
    } finally {
      server.close();
    }
    expect(await socketBlocked({ host: "127.0.0.1", port })).toBe(true);
    expect(socketTarget("10.0.0.1:8080")).toEqual({ host: "10.0.0.1", port: 8080 });
    expect(socketTarget(undefined)).toEqual({ host: "1.1.1.1", port: 443 });
  });

  it("writes only allow-listed codes to standard error", () => {
    const written: string[] = [];
    reportCode("LOCK_MISMATCH", (t) => written.push(t));
    reportCode("Sample Care Hospital" as never, (t) => written.push(t));
    expect(written).toEqual(["LOCK_MISMATCH\n", "ENGINE_FAILED\n"]);
  });
});

const VERSIONS: ReaderVersions = {
  pdf: { name: "pdfjs-text", version: "6.5.438" },
  ocr: { name: "tesseract-js", version: "7.0.0" },
};

function fakeEngines(
  overrides: Partial<Engines> & { numPages?: number; text?: Token[]; tempDir?: string } = {},
): Engines {
  return {
    async openPdf() {
      return {
        numPages: overrides.numPages ?? 1,
        async textTokens() {
          if (overrides.tempDir)
            writeFileSync(path.join(overrides.tempDir, "scratch.bin"), "synthetic");
          return {
            tokens: overrides.text ?? [tok("Bill No: SYN-1", 10, 10)],
            width: 595,
            height: 842,
          };
        },
        async renderPng() {
          return new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
        },
        async close() {},
      };
    },
    async ocr() {
      return { tokens: [tok("Bill No: SYN-9", 10, 10, 0.8)] };
    },
    async close() {},
    ...overrides,
  };
}

describe("handling one page", () => {
  let root: string;
  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), "hbc-reader-"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  const request = (pageImage: Uint8Array) => ({
    pageNumber: 1,
    documentType: "final-bill",
    pageImage,
  });
  const PDF = new TextEncoder().encode("%PDF-1.4");

  it("reads a digital PDF from its text layer with confidence 1", async () => {
    const answer = await handlePage(request(PDF), fakeEngines(), VERSIONS, createTempArea(root));
    expect(answer).toMatchObject({
      ok: true,
      reading: { readerName: "pdfjs-text", legibility: 1 },
    });
  });

  it("reads an image-only PDF and an image by OCR, legibility from the words", async () => {
    const scanned = await handlePage(
      request(PDF),
      fakeEngines({ text: [] }),
      VERSIONS,
      createTempArea(root),
    );
    expect(scanned).toMatchObject({
      ok: true,
      reading: { readerName: "tesseract-js", legibility: 0.8 },
    });
    const photo = await handlePage(
      request(await pageBytes("photo-pharmacy-bill")),
      fakeEngines(),
      VERSIONS,
      createTempArea(root),
    );
    expect(photo).toMatchObject({ ok: true, reading: { readerName: "tesseract-js" } });
  });

  it("refuses a multi-page PDF, a page that is neither PDF nor image, and a PDF that does not open", async () => {
    const temp = createTempArea(root);
    expect(await handlePage(request(PDF), fakeEngines({ numPages: 2 }), VERSIONS, temp)).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
    });
    expect(
      await handlePage(request(new TextEncoder().encode("text")), fakeEngines(), VERSIONS, temp),
    ).toEqual({ ok: false, code: "VALIDATION_FAILED" });
    const broken = fakeEngines({ openPdf: async () => Promise.reject(new Error("bad pdf")) });
    expect(await handlePage(request(PDF), broken, VERSIONS, temp)).toEqual({
      ok: false,
      code: "VALIDATION_FAILED",
    });
  });

  it("answers INTERNAL when an engine faults", async () => {
    const faulty = fakeEngines({ ocr: async () => Promise.reject(new Error("engine fault")) });
    expect(
      await handlePage(
        request(await pageBytes("photo-pharmacy-bill")),
        faulty,
        VERSIONS,
        createTempArea(root),
      ),
    ).toEqual({ ok: false, code: "INTERNAL" });
  });

  it("leaves the private temporary folder empty after each page", async () => {
    const temp = createTempArea(root);
    await handlePage(request(PDF), fakeEngines({ tempDir: temp.path }), VERSIONS, temp);
    expect(temp.isEmpty()).toBe(true);
    temp.remove();
  });
});

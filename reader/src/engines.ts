/**
 * The real engines (bill-analysis TS-1, TS-2; Code Generation Q2 A): pdf.js for text layers and
 * page rendering, with @napi-rs/canvas behind pdf.js in Node, and tesseract.js for OCR. Every
 * program and model file is local and pinned in `reader-image.lock.json`; nothing is fetched.
 * Loaded only by `main.ts`, inside the reader process: the worker loads no OCR or PDF library.
 */
import path from "node:path";
import type { Engines, PdfDocument } from "./engines.types.ts";
import type { Token } from "./layout.ts";
import { tokensFromWords, wordsOf } from "./ocr.ts";
import { tokensFromTextItems, type PdfTextItem } from "./pdfText.ts";
import { packageDir } from "./selfCheck.ts";

/** The OCR language model: English, the 4.0.0 "best int" LSTM model from @tesseract.js-data/eng. */
export const OCR_MODEL_DIR = "4.0.0_best_int";

export async function createEngines(from: string, tempDir: string): Promise<Engines> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const tesseract = await import("tesseract.js");
  const langDir = packageDir(from, "@tesseract.js-data/eng");
  if (!langDir) throw new Error("ocr model package missing");
  let worker: Awaited<ReturnType<typeof tesseract.createWorker>> | undefined;

  async function ocrWorker() {
    worker ??= await tesseract.createWorker("eng", tesseract.OEM.LSTM_ONLY, {
      langPath: path.join(langDir!, OCR_MODEL_DIR),
      cachePath: tempDir,
      cacheMethod: "none",
      gzip: true,
    });
    return worker;
  }

  async function openPdf(bytes: Uint8Array): Promise<PdfDocument> {
    const task = pdfjs.getDocument({
      data: new Uint8Array(bytes),
      disableFontFace: true,
      useSystemFonts: false,
      verbosity: 0,
    });
    const doc = await task.promise;
    return {
      numPages: doc.numPages,
      async textTokens() {
        const page = await doc.getPage(1);
        const viewport = page.getViewport({ scale: 1 });
        const content = await page.getTextContent();
        const items = content.items.filter(
          (item): item is PdfTextItem & typeof item => "str" in item,
        );
        return {
          tokens: tokensFromTextItems(items, viewport.height),
          width: viewport.width,
          height: viewport.height,
        };
      },
      async renderPng(scale: number) {
        const page = await doc.getPage(1);
        const viewport = page.getViewport({ scale });
        const factory = doc.canvasFactory as {
          create(
            w: number,
            h: number,
          ): { canvas: { toBuffer(type: string): Buffer }; context: unknown };
        };
        const { canvas, context } = factory.create(
          Math.ceil(viewport.width),
          Math.ceil(viewport.height),
        );
        await page.render({ canvasContext: context, viewport, canvas } as unknown as Parameters<
          typeof page.render
        >[0]).promise;
        return new Uint8Array(canvas.toBuffer("image/png"));
      },
      async close() {
        await task.destroy();
      },
    };
  }

  async function ocr(image: Uint8Array): Promise<{ tokens: Token[] }> {
    const w = await ocrWorker();
    const result = await w.recognize(Buffer.from(image), {}, { blocks: true, text: false });
    return { tokens: tokensFromWords(wordsOf(result.data)) };
  }

  return {
    openPdf,
    ocr,
    async close() {
      await worker?.terminate();
    },
  };
}

/*
 * What the renderer does with one file (test-set-quality security-design sections 4 and 5;
 * infrastructure-specification "The renderer"). pdf.js runs with no evaluation, and XFA, font faces,
 * system fonts and scripting off, and annotations and forms are not drawn, so nothing a PDF carries
 * can run. Pages are drawn at 150 dpi, capped at 4,000 pixels on the longer side. It logs nothing.
 */
import {
  MAX_PIXELS,
  RENDER_DPI,
  type RenderAnswerHeader,
  type RenderFlags,
  type RenderRequest,
} from "../../units/test-set-quality/render/protocol.ts";

/** What one render answers: the header fields and, for a page, its picture. */
export interface RenderResult {
  readonly header: Omit<RenderAnswerHeader, "requestId" | "pngBytes">;
  readonly png?: Uint8Array;
}

const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-

/** True when the bytes start with `%PDF-`. */
export function isPdf(bytes: Uint8Array): boolean {
  return PDF_MAGIC.every((b, i) => bytes[i] === b);
}

function contains(bytes: Uint8Array, text: string): boolean {
  const needle = new TextEncoder().encode(text);
  outer: for (let i = 0; i + needle.length <= bytes.length; i += 1) {
    for (let j = 0; j < needle.length; j += 1) if (bytes[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

/** Signs in the raw bytes, for objects pdf.js does not surface (uncompressed only). */
function rawFlags(bytes: Uint8Array): Partial<RenderFlags> {
  return {
    javascript: contains(bytes, "/JavaScript") || contains(bytes, "/JS"),
    launchAction: contains(bytes, "/Launch"),
    embeddedFiles: contains(bytes, "/EmbeddedFile"),
    xfa: contains(bytes, "/XFA"),
  };
}

type PdfjsModule = typeof import("pdfjs-dist/legacy/build/pdf.mjs");

async function loadPdfjs(): Promise<PdfjsModule> {
  return import("pdfjs-dist/legacy/build/pdf.mjs");
}

function isMemoryError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return error instanceof RangeError || /alloc|out of memory|memory/i.test(message);
}

/** Renders one page of an open document to PNG. */
async function drawPage(
  doc: Awaited<ReturnType<PdfjsModule["getDocument"]>["promise"]>,
  pageNumber: number,
): Promise<Uint8Array> {
  const page = await doc.getPage(pageNumber);
  const unit = page.getViewport({ scale: 1 });
  const scale = Math.min(RENDER_DPI / 72, MAX_PIXELS / Math.max(unit.width, unit.height));
  const viewport = page.getViewport({ scale });
  const factory = doc.canvasFactory as {
    create(w: number, h: number): { canvas: { toBuffer(type: string): Buffer }; context: unknown };
  };
  const width = Math.min(MAX_PIXELS, Math.max(1, Math.floor(viewport.width)));
  const height = Math.min(MAX_PIXELS, Math.max(1, Math.floor(viewport.height)));
  const { canvas, context } = factory.create(width, height);
  await page.render({
    canvasContext: context,
    viewport,
    canvas,
    annotationMode: 0, // AnnotationMode.DISABLE: no annotations or forms are drawn
  } as unknown as Parameters<typeof page.render>[0]).promise;
  return new Uint8Array(canvas.toBuffer("image/png"));
}

/** Handles one request on one file. */
export async function renderFile(request: RenderRequest, file: Uint8Array): Promise<RenderResult> {
  if (!isPdf(file)) return { header: { outcome: "refused" } };
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({
    data: new Uint8Array(file),
    // pdf.js 6 has no `isEvalSupported` option: it never evaluates code (no eval or Function in
    // the pinned build), so the setting of security-design section 5 holds without it.
    enableXfa: false,
    disableFontFace: true,
    useSystemFonts: false,
    useWorkerFetch: false,
    stopAtErrors: true,
    verbosity: 0,
  });
  try {
    let doc;
    try {
      doc = await task.promise;
    } catch (error) {
      if ((error as { name?: string })?.name === "PasswordException") {
        const flags: RenderFlags = {
          encrypted: true,
          embeddedFiles: false,
          javascript: false,
          launchAction: false,
          xfa: false,
          ...rawFlags(file),
        };
        return { header: { outcome: "ok", pageCount: 0, flags } };
      }
      if (isMemoryError(error)) return { header: { outcome: "memory" } };
      return { header: { outcome: "refused" } };
    }
    if (request.mode === "page") {
      if (!request.page || request.page > doc.numPages) return { header: { outcome: "refused" } };
      return {
        header: { outcome: "ok", pageCount: doc.numPages },
        png: await drawPage(doc, request.page),
      };
    }
    const raw = rawFlags(file);
    const attachments = await doc.getAttachments().catch(() => null);
    const jsActions = await doc.getJSActions().catch(() => null);
    const flags: RenderFlags = {
      encrypted: false,
      embeddedFiles:
        Boolean(raw.embeddedFiles) || (attachments !== null && Object.keys(attachments).length > 0),
      javascript:
        Boolean(raw.javascript) || (jsActions !== null && Object.keys(jsActions).length > 0),
      launchAction: Boolean(raw.launchAction),
      xfa: Boolean(raw.xfa) || Boolean((doc as unknown as { isPureXfa?: boolean }).isPureXfa),
    };
    const safe = !Object.values(flags).some(Boolean) && doc.numPages >= 1;
    const png = safe ? await drawPage(doc, 1) : undefined;
    return { header: { outcome: "ok", pageCount: doc.numPages, flags }, ...(png ? { png } : {}) };
  } catch (error) {
    if (isMemoryError(error)) return { header: { outcome: "memory" } };
    return { header: { outcome: "refused" } };
  } finally {
    await task.destroy().catch(() => undefined);
  }
}

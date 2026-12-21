/*
 * One intake request, both modes (document-intake security-design sections 5 to 8; CN-DI5):
 * the format from the file's own first bytes, then the PDF route (cut.ts), the photo route
 * (photos.ts) or the HEIC route (heic.ts). `intake-inspect` answers the format, the page count,
 * whether the file is encrypted and page-1 text of at most 500 characters; `intake-cut` also
 * answers the one-page parts. A file in no accepted format, or one that fails any check, is
 * `damaged`. Photos are one page.
 */
import {
  MAX_INTAKE_TEXT_BYTES,
  type IntakeAnswerHeader,
  type IntakeFormat,
  type IntakeRequest,
} from "../../../contracts/server/renderer/protocol.ts";
import { pdfRoute } from "./cut.ts";
import { heicRoute } from "./heic.ts";
import { photoRoute } from "./photos.ts";

const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d];
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const HEIF_BRANDS = new Set(["heic", "heix", "hevc", "heim", "heis", "mif1", "msf1"]);

const at = (bytes: Uint8Array, prefix: readonly number[], offset = 0) =>
  bytes.length >= offset + prefix.length && prefix.every((b, i) => bytes[offset + i] === b);
const ascii = (bytes: Uint8Array, start: number, n: number) =>
  bytes.length >= start + n ? String.fromCharCode(...bytes.subarray(start, start + n)) : "";

/** The format from the first bytes, by the same rules as the app's check (BR3.5). */
export function formatOf(bytes: Uint8Array): IntakeFormat | undefined {
  if (at(bytes, [0xff, 0xd8, 0xff])) return "jpeg";
  if (at(bytes, PNG)) return "png";
  if (ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 4) === "WEBP") return "webp";
  if (ascii(bytes, 4, 4) === "ftyp") {
    const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
    const end = Math.min(size, bytes.length);
    if (size >= 16 && HEIF_BRANDS.has(ascii(bytes, 8, 4))) return "heic";
    for (let i = 16; size >= 16 && i + 4 <= end; i += 4)
      if (HEIF_BRANDS.has(ascii(bytes, i, 4))) return "heic";
  }
  const window = Math.min(bytes.length, 1024) - PDF.length;
  for (let i = 0; i <= window; i += 1) if (at(bytes, PDF, i)) return "pdf";
  return undefined;
}

/** What one request answers: the header fields, the text and the parts. */
export interface IntakeResult {
  readonly header: Omit<IntakeAnswerHeader, "requestId" | "textLength" | "partLengths">;
  readonly text: Uint8Array;
  readonly parts: readonly Uint8Array[];
}

const NONE = new Uint8Array(0);

function textBytes(text: string): Uint8Array {
  const bytes = new TextEncoder().encode(text);
  return bytes.byteLength <= MAX_INTAKE_TEXT_BYTES ? bytes : NONE;
}

/** Handles one intake request on one file. The password buffer is overwritten before it returns. */
export async function handleIntake(
  request: IntakeRequest,
  password: Uint8Array,
  file: Uint8Array,
): Promise<IntakeResult> {
  const cut = request.mode === "intake-cut";
  const format = formatOf(file);
  try {
    if (!format) return { header: { outcome: "damaged" }, text: NONE, parts: [] };
    if (format === "pdf") {
      const answer = await pdfRoute(file, password, request.maxPages, cut);
      const header = {
        outcome: answer.outcome,
        format,
        encrypted: answer.encrypted,
        ...(answer.pageCount !== undefined ? { pageCount: answer.pageCount } : {}),
      };
      return {
        header,
        text: answer.outcome === "ok" ? textBytes(answer.text) : NONE,
        parts: answer.outcome === "ok" ? answer.parts : [],
      };
    }
    if (request.maxPages < 1) {
      return { header: { outcome: "too-many-pages", format, pageCount: 1 }, text: NONE, parts: [] };
    }
    const saved = format === "heic" ? await heicRoute(file) : await photoRoute(format, file);
    if (!saved) return { header: { outcome: "damaged", format }, text: NONE, parts: [] };
    return {
      header: { outcome: "ok", format, pageCount: 1, encrypted: false },
      text: NONE,
      parts: cut ? [saved] : [],
    };
  } finally {
    password.fill(0);
  }
}

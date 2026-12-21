// The five accepted formats, decided from a file's own first bytes only, never its name or claimed
// media type (BR3.5; security-design section 5; code-generation Step 5). Pure: no I/O.
import "@/units/document-intake/boundary";
import type { FileFormat } from "@/units/document-intake/model/records";

/** How far into a file `%PDF-` may start (security-design section 5). */
export const PDF_HEADER_WINDOW = 1024;
/** The bytes a format check needs: the PDF window covers every other rule too. */
export const FORMAT_PROBE_BYTES = PDF_HEADER_WINDOW;

const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const HEIF_BRANDS = new Set(["heic", "heix", "hevc", "heim", "heis", "mif1", "msf1"]);

function startsWith(bytes: Uint8Array, prefix: readonly number[], at = 0): boolean {
  if (bytes.length < at + prefix.length) return false;
  return prefix.every((b, i) => bytes[at + i] === b);
}

function ascii(bytes: Uint8Array, start: number, length: number): string {
  if (bytes.length < start + length) return "";
  return String.fromCharCode(...bytes.subarray(start, start + length));
}

function findPdfHeader(bytes: Uint8Array): boolean {
  const end = Math.min(bytes.length, PDF_HEADER_WINDOW) - PDF.length;
  for (let i = 0; i <= end; i += 1) if (startsWith(bytes, PDF, i)) return true;
  return false;
}

/** The ftyp box at offset 4 with a major or compatible HEIF brand. */
function isHeif(bytes: Uint8Array): boolean {
  if (ascii(bytes, 4, 4) !== "ftyp") return false;
  const boxSize = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
  if (boxSize < 16) return false;
  const end = Math.min(boxSize, bytes.length);
  if (HEIF_BRANDS.has(ascii(bytes, 8, 4))) return true;
  for (let at = 16; at + 4 <= end; at += 4) if (HEIF_BRANDS.has(ascii(bytes, at, 4))) return true;
  return false;
}

/**
 * The format of a file from its first bytes, or `undefined` when none matches (then the file is
 * refused with UNSUPPORTED_FORMAT). JPEG, PNG, WebP and HEIC are checked at their fixed offsets
 * first, so a photo whose bytes happen to hold `%PDF-` later is still a photo.
 */
export function detectFormat(firstBytes: Uint8Array): FileFormat | undefined {
  if (startsWith(firstBytes, [0xff, 0xd8, 0xff])) return "jpeg";
  if (startsWith(firstBytes, PNG)) return "png";
  if (ascii(firstBytes, 0, 4) === "RIFF" && ascii(firstBytes, 8, 4) === "WEBP") return "webp";
  if (isHeif(firstBytes)) return "heic";
  if (findPdfHeader(firstBytes)) return "pdf";
  return undefined;
}

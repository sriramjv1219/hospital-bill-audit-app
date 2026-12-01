import "server-only";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";

/** The largest page the gateway hands on: 25,000,000 bytes (NFR7.4). */
export const MAX_PAGE_BYTES = 25_000_000;

/** What a page is by its leading bytes. */
export type PageKind = "pdf" | "image";

const startsWith = (bytes: Uint8Array, prefix: readonly number[], at = 0) =>
  bytes.length >= at + prefix.length && prefix.every((b, i) => bytes[at + i] === b);

const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));

/** The image formats a page may be in, by their leading bytes. */
const IMAGE_SIGNATURES: readonly {
  prefix: readonly number[];
  at?: number;
  also?: [number[], number];
}[] = [
  { prefix: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] }, // PNG
  { prefix: [0xff, 0xd8, 0xff] }, // JPEG
  { prefix: ascii("RIFF"), also: [ascii("WEBP"), 8] }, // WebP
  { prefix: [0x49, 0x49, 0x2a, 0x00] }, // TIFF, little-endian
  { prefix: [0x4d, 0x4d, 0x00, 0x2a] }, // TIFF, big-endian
];

/**
 * Checks page bytes before they reach the gateway (NFR7.4; security-design.md section 4): at
 * most 25,000,000 bytes, and a PDF or an image by their leading bytes, never by a file name.
 * Anything else is `VALIDATION_FAILED`. That a PDF has exactly one page is checked by the
 * reader, which parses it (NFR Design R-04).
 */
export function checkPageBytes(bytes: Uint8Array): Result<PageKind> {
  if (bytes.byteLength === 0) return fail("VALIDATION_FAILED", "page is empty");
  if (bytes.byteLength > MAX_PAGE_BYTES) return fail("VALIDATION_FAILED", "page is too large");
  if (startsWith(bytes, ascii("%PDF-"))) return ok("pdf");
  for (const signature of IMAGE_SIGNATURES) {
    if (!startsWith(bytes, signature.prefix, signature.at)) continue;
    if (signature.also && !startsWith(bytes, signature.also[0], signature.also[1])) continue;
    return ok("image");
  }
  return fail("VALIDATION_FAILED", "page is not a PDF or an image");
}

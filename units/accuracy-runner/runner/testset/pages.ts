/*
 * The page limits of the input checks (security-design.md section 3; NFR7.3), following
 * bill-analysis's limits (its NFR7.4): a page is an image or a one-page PDF of at most 25,000,000
 * bytes. The kind is decided by the leading bytes and must agree with the page's file name.
 */

/** The largest page the runner accepts, as bill-analysis does. */
export const MAX_PAGE_BYTES = 25_000_000;

const startsWith = (bytes: Uint8Array, prefix: readonly number[]) =>
  bytes.length >= prefix.length && prefix.every((b, i) => bytes[i] === b);

const PDF = [0x25, 0x50, 0x44, 0x46, 0x2d]; // %PDF-
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const JPEG = [0xff, 0xd8, 0xff];

/** The number of page objects in a PDF (`/Type /Page`, not `/Pages`). */
export function pdfPageCount(bytes: Uint8Array): number {
  const text = new TextDecoder("latin1").decode(bytes);
  return (text.match(/\/Type\s*\/Page(?![A-Za-z])/g) ?? []).length;
}

/** Why a page is refused, or `undefined` when it passes the limits. */
export function pageProblem(file: string, bytes: Uint8Array): string | undefined {
  if (bytes.byteLength === 0) return "empty";
  if (bytes.byteLength > MAX_PAGE_BYTES) return "too-large";
  if (file.endsWith(".pdf")) {
    if (!startsWith(bytes, PDF)) return "not-a-pdf";
    return pdfPageCount(bytes) === 1 ? undefined : "not-one-page";
  }
  if (file.endsWith(".png")) return startsWith(bytes, PNG) ? undefined : "not-an-image";
  if (file.endsWith(".jpg") || file.endsWith(".jpeg")) {
    return startsWith(bytes, JPEG) ? undefined : "not-an-image";
  }
  return "unknown-kind";
}

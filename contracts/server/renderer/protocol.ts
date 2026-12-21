/*
 * The renderer protocol (test-set-quality security-design section 5; document-intake
 * security-design section 7; change note CN-DI5). Moved here from
 * `units/test-set-quality/render/protocol.ts` (document-intake code-generation Step 3), which
 * re-exports it unchanged, so both units use it without a unit dependency. Shared by the app
 * side and the sandboxed renderer program (`renderer/src/`), so it imports nothing: no
 * server-only, no contracts, no Node module.
 *
 * test-set-quality modes. Request: one JSON line `{ requestId, mode, page? }`, then the file
 * bytes until the end of input. The request ID arrives on standard input, never as an argument,
 * so a renderer started ahead of any request can still receive it. Answer: one JSON header line
 * `{ requestId, outcome, pageCount?, flags?, pngBytes? }`, then exactly `pngBytes` bytes of PNG.
 *
 * Intake modes (document-intake, NFR7.8). Request: a header line of at most 4 KiB
 * `{ requestId, mode, maxPages }`, a 4-byte big-endian password length (0 when there is none),
 * the password, then the file to the end of input. Answer, written only after every part has
 * passed its checks: a header line of at most 16 KiB `{ requestId, outcome, format?, pageCount?,
 * encrypted?, textLength, partLengths }`, then the page-1 text, then the parts in page order.
 */

/** What a renderer is asked: check a file (page count and flags, plus page 1's picture), or render one page. */
export const RENDER_MODES = ["check", "page"] as const;
/** A render mode. */
export type RenderMode = (typeof RENDER_MODES)[number];

/** How one render ended (monitoring-design `test_set_renders_total` by outcome). */
export const RENDER_OUTCOMES = ["ok", "refused", "timeout", "memory"] as const;
/** A render outcome. */
export type RenderOutcomeKind = (typeof RENDER_OUTCOMES)[number];

/** What a PDF check reports besides its page count (security-design section 4). */
export interface RenderFlags {
  readonly encrypted: boolean;
  readonly embeddedFiles: boolean;
  readonly javascript: boolean;
  readonly launchAction: boolean;
  readonly xfa: boolean;
}

/** One request. */
export interface RenderRequest {
  readonly requestId: string;
  readonly mode: RenderMode;
  /** The page to render, from 1 (mode `page`). */
  readonly page?: number;
}

/** The answer header. */
export interface RenderAnswerHeader {
  readonly requestId: string;
  readonly outcome: RenderOutcomeKind;
  readonly pageCount?: number;
  readonly flags?: RenderFlags;
  readonly pngBytes?: number;
}

/** A parsed answer: its header and its picture, if any. */
export interface RenderAnswer {
  readonly header: RenderAnswerHeader;
  readonly png?: Uint8Array;
}

/** The longest request or header line. */
export const MAX_LINE_BYTES = 1024;
/** The largest picture an answer may carry: 4,000 by 4,000 pixels of RGBA, compressed or not. */
export const MAX_PNG_BYTES = 64 * 1024 * 1024;
/** The longer side of a rendered page, in pixels (security-design section 5). */
export const MAX_PIXELS = 4000;
/** The resolution pages are rendered at (security-design section 5). */
export const RENDER_DPI = 150;
/** The most pages a renderer is asked about. */
export const MAX_PAGES = 60;

/** The 8-byte PNG signature. */
export const PNG_SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

const REQUEST_ID = /^req_[A-Za-z0-9_-]{22}$/;
const FLAG_NAMES = ["encrypted", "embeddedFiles", "javascript", "launchAction", "xfa"] as const;

/** A protocol refusal: why the bytes could not be read. */
export type ProtocolResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: string };

const good = <T>(value: T): ProtocolResult<T> => ({ ok: true, value });
const bad = (reason: string): ProtocolResult<never> => ({ ok: false, reason });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function onlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((k) => allowed.includes(k));
}

/** True when `bytes` starts with the PNG signature. */
export function isPng(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && PNG_SIGNATURE.every((b, i) => bytes[i] === b);
}

/** A PNG's width and height from its IHDR chunk, or undefined when the header is not there. */
export function pngSize(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (!isPng(bytes) || bytes.length < 24) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ihdr = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
  if (ihdr !== "IHDR") return undefined;
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

/** A request as its first line, newline included. */
export function encodeRequest(request: RenderRequest): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(request)}\n`);
}

/** Reads a request line (without its newline), strictly. */
export function parseRequestLine(line: string): ProtocolResult<RenderRequest> {
  if (line.length > MAX_LINE_BYTES) return bad("request line too long");
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return bad("request line is not JSON");
  }
  if (!isRecord(value) || !onlyKeys(value, ["requestId", "mode", "page"]))
    return bad("request shape");
  if (typeof value.requestId !== "string" || !REQUEST_ID.test(value.requestId))
    return bad("request ID");
  if (!(RENDER_MODES as readonly unknown[]).includes(value.mode)) return bad("mode");
  if (value.mode === "page") {
    if (
      !Number.isInteger(value.page) ||
      (value.page as number) < 1 ||
      (value.page as number) > MAX_PAGES
    ) {
      return bad("page");
    }
  } else if (value.page !== undefined) {
    return bad("page in check mode");
  }
  return good(value as unknown as RenderRequest);
}

/** An answer as bytes: its header line, then its picture. */
export function encodeAnswer(
  header: Omit<RenderAnswerHeader, "pngBytes">,
  png?: Uint8Array,
): Uint8Array {
  const full: RenderAnswerHeader = png ? { ...header, pngBytes: png.byteLength } : header;
  const line = new TextEncoder().encode(`${JSON.stringify(full)}\n`);
  const out = new Uint8Array(line.byteLength + (png?.byteLength ?? 0));
  out.set(line, 0);
  if (png) out.set(png, line.byteLength);
  return out;
}

/**
 * Reads a renderer's whole answer, strictly: one header line of known fields, the request ID it was
 * sent, a known outcome, and for `ok` exactly the announced number of PNG bytes, which must be a PNG.
 * Anything else is refused, so a misbehaving renderer can never pass other bytes on.
 */
export function parseAnswer(bytes: Uint8Array, requestId: string): ProtocolResult<RenderAnswer> {
  const newline = bytes.indexOf(0x0a);
  if (newline < 0 || newline > MAX_LINE_BYTES) return bad("no header line");
  let value: unknown;
  try {
    value = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, newline)),
    );
  } catch {
    return bad("header is not JSON");
  }
  if (
    !isRecord(value) ||
    !onlyKeys(value, ["requestId", "outcome", "pageCount", "flags", "pngBytes"])
  ) {
    return bad("header shape");
  }
  if (value.requestId !== requestId) return bad("request ID does not match");
  if (!(RENDER_OUTCOMES as readonly unknown[]).includes(value.outcome)) return bad("outcome");
  if (value.pageCount !== undefined) {
    const n = value.pageCount;
    if (!Number.isInteger(n) || (n as number) < 0 || (n as number) > 100_000)
      return bad("page count");
  }
  if (value.flags !== undefined) {
    const flags = value.flags;
    if (!isRecord(flags) || !onlyKeys(flags, FLAG_NAMES)) return bad("flags");
    if (!FLAG_NAMES.every((f) => typeof flags[f] === "boolean")) return bad("flags");
  }
  const rest = bytes.subarray(newline + 1);
  if (value.pngBytes === undefined) {
    if (rest.byteLength !== 0) return bad("bytes after a header with no picture");
    return good({ header: value as unknown as RenderAnswerHeader });
  }
  const n = value.pngBytes;
  if (
    value.outcome !== "ok" ||
    !Number.isInteger(n) ||
    (n as number) < 8 ||
    (n as number) > MAX_PNG_BYTES
  ) {
    return bad("picture length");
  }
  if (rest.byteLength !== n) return bad("picture length does not match");
  if (!isPng(rest)) return bad("picture is not a PNG");
  const size = pngSize(rest);
  if (!size || size.width > MAX_PIXELS || size.height > MAX_PIXELS) return bad("picture size");
  return good({ header: value as unknown as RenderAnswerHeader, png: rest.slice() });
}

// ---------- Intake modes (document-intake, CN-DI5) ----------

/** The intake modes: inspect a file, or cut it into one-page parts (document-intake section 2a). */
export const INTAKE_MODES = ["intake-inspect", "intake-cut"] as const;
/** An intake mode. */
export type IntakeMode = (typeof INTAKE_MODES)[number];

/**
 * How an intake call ended, as the renderer answers it (observability-design
 * `document_intake_render_total`). `timeout` and `memory` are decided by the client, not sent.
 */
export const INTAKE_OUTCOMES = [
  "ok",
  "damaged",
  "wrong-password",
  "too-many-pages",
  "encrypted",
] as const;
/** An intake outcome the renderer may answer. */
export type IntakeOutcome = (typeof INTAKE_OUTCOMES)[number];

/** The formats the renderer reports (document-intake security-design section 5). */
export const INTAKE_FORMATS = ["pdf", "jpeg", "png", "webp", "heic"] as const;
/** A format. */
export type IntakeFormat = (typeof INTAKE_FORMATS)[number];

/** The longest intake request header line, newline excluded (NFR7.8). */
export const MAX_INTAKE_HEADER_BYTES = 4 * 1024;
/** The longest intake answer header line, newline excluded (NFR7.8). */
export const MAX_INTAKE_ANSWER_HEADER_BYTES = 16 * 1024;
/** The longest password, in UTF-8 bytes (C8 `unlockPdf`). */
export const MAX_PASSWORD_BYTES = 1024;
/** The largest file the renderer is sent (BR2.2). */
export const MAX_INTAKE_FILE_BYTES = 25_000_000;
/** The largest one part may be (NFR7.16). */
export const MAX_PART_BYTES = 25_000_000;
/** The largest a file's parts may be together (NFR7.16). */
export const MAX_PARTS_TOTAL_BYTES = 100_000_000;
/** The longest page-1 text, in characters (BR6.2). */
export const MAX_INTAKE_TEXT_CHARS = 500;
/** The longest page-1 text in UTF-8 bytes: 500 characters of at most 4 bytes. */
export const MAX_INTAKE_TEXT_BYTES = MAX_INTAKE_TEXT_CHARS * 4;
/** The most pages an intake call may be allowed (BR2.3). */
export const MAX_INTAKE_PAGES = 60;
/** The longest whole intake request: header, length, password and file (NFR7.8). */
export const MAX_INTAKE_REQUEST_BYTES =
  MAX_INTAKE_HEADER_BYTES + 1 + 4 + MAX_PASSWORD_BYTES + MAX_INTAKE_FILE_BYTES;

/** One intake request header. `maxPages` is 60, or 1 for a replacement (BR2.4). */
export interface IntakeRequest {
  readonly requestId: string;
  readonly mode: IntakeMode;
  readonly maxPages: number;
}

/** The intake answer header. */
export interface IntakeAnswerHeader {
  readonly requestId: string;
  readonly outcome: IntakeOutcome;
  readonly format?: IntakeFormat;
  readonly pageCount?: number;
  readonly encrypted?: boolean;
  /** UTF-8 bytes of page-1 text after the header; 0 when there is none. */
  readonly textLength: number;
  /** Byte length of each part, in page order; empty unless `ok` in `intake-cut`. */
  readonly partLengths: readonly number[];
}

/**
 * The bytes that open an intake request: the header line, the 4-byte big-endian password
 * length and the password. The file follows to the end of input. The password never appears
 * in the header.
 */
export function encodeIntakeRequestPrefix(
  request: IntakeRequest,
  password?: Uint8Array,
): ProtocolResult<Uint8Array> {
  const line = new TextEncoder().encode(`${JSON.stringify(request)}\n`);
  if (line.byteLength - 1 > MAX_INTAKE_HEADER_BYTES) return bad("header line too long");
  const secret = password ?? new Uint8Array(0);
  if (secret.byteLength > MAX_PASSWORD_BYTES) return bad("password too long");
  const out = new Uint8Array(line.byteLength + 4 + secret.byteLength);
  out.set(line, 0);
  new DataView(out.buffer).setUint32(line.byteLength, secret.byteLength);
  out.set(secret, line.byteLength + 4);
  return good(out);
}

/** Reads an intake request header line (without its newline), strictly. */
export function parseIntakeRequestLine(line: string): ProtocolResult<IntakeRequest> {
  if (line.length > MAX_INTAKE_HEADER_BYTES) return bad("request line too long");
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return bad("request line is not JSON");
  }
  if (!isRecord(value) || !onlyKeys(value, ["requestId", "mode", "maxPages"]))
    return bad("request shape");
  if (typeof value.requestId !== "string" || !REQUEST_ID.test(value.requestId))
    return bad("request ID");
  if (!(INTAKE_MODES as readonly unknown[]).includes(value.mode)) return bad("mode");
  const max = value.maxPages;
  if (!Number.isInteger(max) || (max as number) < 1 || (max as number) > MAX_INTAKE_PAGES)
    return bad("max pages");
  return good(value as unknown as IntakeRequest);
}

/** Reads the 4-byte password length, refusing one over the bound. */
export function parsePasswordLength(bytes: Uint8Array): ProtocolResult<number> {
  if (bytes.byteLength !== 4) return bad("password length needs 4 bytes");
  const n = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0);
  if (n > MAX_PASSWORD_BYTES) return bad("password too long");
  return good(n);
}

/** The intake answer header line as bytes, newline included. */
export function encodeIntakeAnswerHeader(header: IntakeAnswerHeader): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(header)}\n`);
}

const INTAKE_ANSWER_KEYS = [
  "requestId",
  "outcome",
  "format",
  "pageCount",
  "encrypted",
  "textLength",
  "partLengths",
] as const;

/**
 * Reads an intake answer header line (without its newline), strictly, against the request it
 * answers: known fields only, the same request ID, a known outcome and format, and every length
 * inside its bound (NFR7.8, NFR7.16). Parts are only allowed for an `ok` cut, one per page and
 * no more than the request allowed. Anything else is refused, so the caller treats the file as
 * `damaged`.
 */
export function parseIntakeAnswerHeader(
  line: Uint8Array,
  request: IntakeRequest,
): ProtocolResult<IntakeAnswerHeader> {
  if (line.byteLength > MAX_INTAKE_ANSWER_HEADER_BYTES) return bad("header line too long");
  let value: unknown;
  try {
    value = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(line));
  } catch {
    return bad("header is not JSON");
  }
  if (!isRecord(value) || !onlyKeys(value, INTAKE_ANSWER_KEYS)) return bad("header shape");
  if (value.requestId !== request.requestId) return bad("request ID does not match");
  if (!(INTAKE_OUTCOMES as readonly unknown[]).includes(value.outcome)) return bad("outcome");
  if (value.format !== undefined && !(INTAKE_FORMATS as readonly unknown[]).includes(value.format))
    return bad("format");
  if (value.encrypted !== undefined && typeof value.encrypted !== "boolean")
    return bad("encrypted");
  if (value.pageCount !== undefined) {
    const n = value.pageCount;
    if (!Number.isInteger(n) || (n as number) < 0 || (n as number) > 100_000)
      return bad("page count");
  }
  const text = value.textLength;
  if (!Number.isInteger(text) || (text as number) < 0 || (text as number) > MAX_INTAKE_TEXT_BYTES)
    return bad("text length");
  const parts = value.partLengths;
  if (!Array.isArray(parts)) return bad("part lengths");
  let total = 0;
  for (const n of parts) {
    if (!Number.isInteger(n) || n < 1 || n > MAX_PART_BYTES) return bad("part length");
    total += n;
  }
  if (total > MAX_PARTS_TOTAL_BYTES) return bad("parts too large together");
  if (parts.length > 0) {
    if (value.outcome !== "ok" || request.mode !== "intake-cut") return bad("parts not allowed");
    if (parts.length > request.maxPages) return bad("too many parts");
    if (value.pageCount !== undefined && value.pageCount !== parts.length)
      return bad("parts do not match the page count");
  } else if (value.outcome === "ok" && request.mode === "intake-cut") {
    return bad("a cut with no parts");
  }
  return good(value as unknown as IntakeAnswerHeader);
}

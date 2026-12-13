/*
 * The renderer protocol (security-design section 5; infrastructure-specification "The renderer";
 * code-generation Step 15). Shared by the app side (`render/pool.ts`) and the sandboxed renderer
 * program (`renderer/src/`), so it imports nothing: no server-only, no contracts, no Node module.
 *
 * Request: one JSON line `{ requestId, mode, page? }`, then the file bytes until the end of input.
 * The request ID arrives on standard input, never as an argument, so a renderer started ahead of
 * any request can still receive it. Answer: one JSON header line `{ requestId, outcome,
 * pageCount?, flags?, pngBytes? }`, then exactly `pngBytes` bytes of PNG.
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

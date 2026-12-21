import "server-only";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import { MAX_PASSWORD_BYTES } from "@/contracts/server/schemas/operations";

/*
 * The body of `POST /api/uploads/{fileId}/password` (document-intake security-design section 10,
 * R-09; NFR7.11). The route reads the raw request bytes and this module takes the password's bytes
 * out of them into a buffer of their own, at the byte level, before anything is decoded, so the
 * password never becomes a JavaScript string (which could not be overwritten). The strict schema
 * then sees only `{ "password": <length> }`. The caller overwrites both buffers once the call ends.
 * Every refusal is the same VALIDATION_FAILED, with no detail of what was wrong (NFR7.5).
 */

/** The body as the strict schema sees it, and the password's own bytes. */
export interface TakenPassword {
  readonly password: Uint8Array;
  /** The body with the password's value replaced by its byte length, for the strict schema. */
  readonly rest: { readonly password: number };
}

const BAD = () => fail("VALIDATION_FAILED", "body is not a password body");

const QUOTE = 0x22;
const BACKSLASH = 0x5c;

function isSpace(b: number): boolean {
  return b === 0x20 || b === 0x09 || b === 0x0a || b === 0x0d;
}

/** True when `bytes` is well-formed UTF-8 (no overlong forms, no surrogates). */
export function isUtf8(bytes: Uint8Array): boolean {
  let i = 0;
  while (i < bytes.length) {
    const b = bytes[i];
    let need: number;
    let min: number;
    if (b < 0x80) {
      i += 1;
      continue;
    } else if (b >= 0xc2 && b <= 0xdf) {
      need = 1;
      min = 0x80;
    } else if (b >= 0xe0 && b <= 0xef) {
      need = 2;
      min = 0x800;
    } else if (b >= 0xf0 && b <= 0xf4) {
      need = 3;
      min = 0x10000;
    } else return false;
    if (i + need > bytes.length - 1) return false;
    let cp = b & (0xff >> (need + 2));
    for (let k = 1; k <= need; k += 1) {
      const c = bytes[i + k];
      if (c === undefined || (c & 0xc0) !== 0x80) return false;
      cp = (cp << 6) | (c & 0x3f);
    }
    if (cp < min || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return false;
    i += need + 1;
  }
  return true;
}

function hex(b: number): number {
  if (b >= 0x30 && b <= 0x39) return b - 0x30;
  if (b >= 0x41 && b <= 0x46) return b - 0x37;
  if (b >= 0x61 && b <= 0x66) return b - 0x57;
  return -1;
}

/** Writes the UTF-8 bytes of a code point into `out` at `at`; answers the new position. */
function putCodePoint(out: Uint8Array, at: number, cp: number): number {
  if (cp < 0x80) {
    out[at] = cp;
    return at + 1;
  }
  if (cp < 0x800) {
    out[at] = 0xc0 | (cp >> 6);
    out[at + 1] = 0x80 | (cp & 0x3f);
    return at + 2;
  }
  if (cp < 0x10000) {
    out[at] = 0xe0 | (cp >> 12);
    out[at + 1] = 0x80 | ((cp >> 6) & 0x3f);
    out[at + 2] = 0x80 | (cp & 0x3f);
    return at + 3;
  }
  out[at] = 0xf0 | (cp >> 18);
  out[at + 1] = 0x80 | ((cp >> 12) & 0x3f);
  out[at + 2] = 0x80 | ((cp >> 6) & 0x3f);
  out[at + 3] = 0x80 | (cp & 0x3f);
  return at + 4;
}

/**
 * The end (one past the closing quote) of the JSON string starting at `start`, or -1. When `out`
 * is given, the string's decoded UTF-8 bytes are written into it and their length is answered in
 * `written`; an escape that does not form a valid code point is -1.
 */
function scanString(
  raw: Uint8Array,
  start: number,
  out?: { bytes: Uint8Array; written: number },
): number {
  if (raw[start] !== QUOTE) return -1;
  let i = start + 1;
  while (i < raw.length) {
    const b = raw[i];
    if (b === QUOTE) return i + 1;
    if (b < 0x20) return -1;
    if (b !== BACKSLASH) {
      if (out) {
        if (out.written >= out.bytes.length) return -1;
        out.bytes[out.written] = b;
        out.written += 1;
      }
      i += 1;
      continue;
    }
    const e = raw[i + 1];
    const simple: Record<number, number> = {
      0x22: 0x22,
      0x5c: 0x5c,
      0x2f: 0x2f,
      0x62: 0x08,
      0x66: 0x0c,
      0x6e: 0x0a,
      0x72: 0x0d,
      0x74: 0x09,
    };
    if (e !== undefined && simple[e] !== undefined) {
      if (out) {
        if (out.written >= out.bytes.length) return -1;
        out.bytes[out.written] = simple[e];
        out.written += 1;
      }
      i += 2;
      continue;
    }
    if (e !== 0x75) return -1;
    let cp = 0;
    for (let k = 2; k < 6; k += 1) {
      const h = hex(raw[i + k] ?? -1);
      if (h < 0) return -1;
      cp = cp * 16 + h;
    }
    i += 6;
    if (cp >= 0xd800 && cp <= 0xdbff) {
      // A high surrogate must be followed by an escaped low one.
      if (raw[i] !== BACKSLASH || raw[i + 1] !== 0x75) return -1;
      let low = 0;
      for (let k = 2; k < 6; k += 1) {
        const h = hex(raw[i + k] ?? -1);
        if (h < 0) return -1;
        low = low * 16 + h;
      }
      if (low < 0xdc00 || low > 0xdfff) return -1;
      cp = 0x10000 + ((cp - 0xd800) << 10) + (low - 0xdc00);
      i += 6;
    } else if (cp >= 0xdc00 && cp <= 0xdfff) {
      return -1;
    }
    if (out) {
      if (out.written + 4 > out.bytes.length) return -1;
      out.written = putCodePoint(out.bytes, out.written, cp);
    }
  }
  return -1;
}

const PASSWORD_KEY = new TextEncoder().encode('"password"');

function isPasswordKey(raw: Uint8Array, start: number): boolean {
  for (let k = 0; k < PASSWORD_KEY.length; k += 1) {
    if (raw[start + k] !== PASSWORD_KEY[k]) return false;
  }
  return true;
}

/**
 * Takes the password out of a raw JSON body. The body must be exactly one object with one member,
 * `password`, a string of 1 to 1,024 UTF-8 bytes; anything else (another member, which the strict
 * schema would refuse anyway, a second `password`, an escaped key) is VALIDATION_FAILED.
 */
export function takePassword(raw: Uint8Array): Result<TakenPassword> {
  const skip = (at: number) => {
    while (at < raw.length && isSpace(raw[at])) at += 1;
    return at;
  };
  let i = skip(0);
  if (raw[i] !== 0x7b) return BAD();
  i = skip(i + 1);
  if (!isPasswordKey(raw, i)) return BAD();
  i = skip(i + PASSWORD_KEY.length);
  if (raw[i] !== 0x3a) return BAD();
  i = skip(i + 1);
  // Room for the longest escape's bytes past the limit, so a long password is refused, not cut.
  const out = { bytes: new Uint8Array(MAX_PASSWORD_BYTES + 4), written: 0 };
  try {
    const end = scanString(raw, i, out);
    if (end < 0) return BAD();
    i = skip(end);
    if (raw[i] !== 0x7d || skip(i + 1) !== raw.length) return BAD();
    if (out.written < 1 || out.written > MAX_PASSWORD_BYTES) return BAD();
    const own = out.bytes.slice(0, out.written);
    if (!isUtf8(own)) {
      own.fill(0);
      return BAD();
    }
    return ok({ password: own, rest: { password: out.written } });
  } finally {
    out.bytes.fill(0);
  }
}

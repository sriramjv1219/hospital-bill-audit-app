import "server-only";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import { CHUNK_SIZE } from "@/contracts/server/schemas/operations";

/** The largest JSON request body any C1 route accepts; every C1 body is a few fields. */
export const MAX_JSON_BODY_BYTES = 65_536;

/**
 * Reads a request body of at most `maxBytes` (D-CD16, NFR7.1). A declared
 * `Content-Length` over the limit is refused before anything is read; otherwise the body
 * is read as a stream and refused, and the stream cancelled, as soon as it passes the
 * limit, so an oversized body is never read in full. Every refusal is `VALIDATION_FAILED`.
 */
export async function readBodyLimited(
  request: Request,
  maxBytes: number,
): Promise<Result<Uint8Array>> {
  const declared = request.headers.get("content-length");
  if (declared !== null) {
    if (!/^\d{1,15}$/.test(declared)) return fail("VALIDATION_FAILED", "bad content length");
    if (Number(declared) > maxBytes) return fail("VALIDATION_FAILED", "body over the size limit");
  }
  if (request.body === null) return ok(new Uint8Array());
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return fail("VALIDATION_FAILED", "body over the size limit");
      }
      parts.push(value);
    }
  } catch {
    return fail("VALIDATION_FAILED", "body could not be read");
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    body.set(part, offset);
    offset += part.byteLength;
  }
  return ok(body);
}

/** Reads an upload chunk of at most 4,194,304 bytes (D-CD16; security-design.md section 11). */
export function readChunkBody(request: Request): Promise<Result<Uint8Array>> {
  return readBodyLimited(request, CHUNK_SIZE);
}

/**
 * Reads a JSON body of at most `maxBytes`, 64 KiB unless a route names a larger limit (the C2
 * change-set routes, CN-16). An empty body is `undefined`; text that is not valid UTF-8 JSON is
 * `VALIDATION_FAILED`, with no detail of what was wrong (NFR7.5).
 */
export async function readJsonBody(
  request: Request,
  maxBytes: number = MAX_JSON_BODY_BYTES,
): Promise<Result<unknown>> {
  const raw = await readBodyLimited(request, maxBytes);
  if (!raw.ok) return raw;
  if (raw.value.byteLength === 0) return ok(undefined);
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(raw.value);
    return ok(JSON.parse(text) as unknown);
  } catch {
    return fail("VALIDATION_FAILED", "body is not valid JSON");
  }
}

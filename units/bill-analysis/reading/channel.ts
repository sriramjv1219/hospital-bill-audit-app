import "server-only";

/*
 * The worker side of the reader channel (security-design.md section 2): one length-prefixed
 * request per page over the reader's standard input, one length-prefixed answer over its
 * standard output. Nothing else crosses the channel. The reader program has its own copy of
 * this framing (`reader/src/channel.ts`); a test checks the two agree.
 *
 *   frame   = u32 big-endian payload length, then the payload
 *   request = u32 header length, header JSON { pageNumber, documentType }, then the page bytes
 *   answer  = JSON: { type: "hello", ... } once at start-up, then { ok, reading | code } per page
 */

/** The largest frame either side accepts: a page of 25,000,000 bytes plus its header. */
export const MAX_FRAME_BYTES = 26_000_000;

/** One page request. */
export interface PageRequest {
  readonly pageNumber: number;
  readonly documentType: string;
  readonly pageImage: Uint8Array;
}

/** Encodes a page request as one frame. */
export function encodeRequest(request: PageRequest): Buffer {
  const header = Buffer.from(
    JSON.stringify({ pageNumber: request.pageNumber, documentType: request.documentType }),
    "utf8",
  );
  const payloadLength = 4 + header.length + request.pageImage.byteLength;
  const frame = Buffer.alloc(4 + payloadLength);
  frame.writeUInt32BE(payloadLength, 0);
  frame.writeUInt32BE(header.length, 4);
  header.copy(frame, 8);
  Buffer.from(
    request.pageImage.buffer,
    request.pageImage.byteOffset,
    request.pageImage.byteLength,
  ).copy(frame, 8 + header.length);
  return frame;
}

/** Splits a byte stream into frames; an oversized frame makes the stream malformed. */
export class FrameReader {
  private buffered = Buffer.alloc(0);
  private broken = false;

  /** Adds bytes; returns every complete frame payload, or `malformed` once the stream breaks. */
  push(chunk: Buffer): Buffer[] | "malformed" {
    if (this.broken) return "malformed";
    this.buffered = Buffer.concat([this.buffered, chunk]);
    const frames: Buffer[] = [];
    while (this.buffered.length >= 4) {
      const length = this.buffered.readUInt32BE(0);
      if (length > MAX_FRAME_BYTES) {
        this.broken = true;
        return "malformed";
      }
      if (this.buffered.length < 4 + length) break;
      frames.push(this.buffered.subarray(4, 4 + length));
      this.buffered = this.buffered.subarray(4 + length);
    }
    return frames;
  }
}

/** The reader's start-up self-check, sent as its first answer (security-design.md section 2). */
export interface ReaderHello {
  readonly type: "hello";
  /** Every program and model file matched `reader-image.lock.json` (TS-8). */
  readonly lockVerified: boolean;
  /** The outbound connection attempt failed, as it must (NFR7.5). */
  readonly socketBlocked: boolean;
}

/** Reads an answer payload as JSON; anything that is not a JSON object is malformed. */
export function decodeAnswer(payload: Buffer): Record<string, unknown> | "malformed" {
  try {
    const value: unknown = JSON.parse(payload.toString("utf8"));
    if (typeof value !== "object" || value === null || Array.isArray(value)) return "malformed";
    return value as Record<string, unknown>;
  } catch {
    return "malformed";
  }
}

/** True for a hello whose self-check passed: lock verified and no socket could be opened. */
export function isHealthyHello(answer: Record<string, unknown>): boolean {
  return answer.type === "hello" && answer.lockVerified === true && answer.socketBlocked === true;
}

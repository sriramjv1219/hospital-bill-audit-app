import "server-only";

/*
 * The runner's side of the reader channel (bill-analysis security-design.md section 2; the reader
 * program's own copy is `reader/src/channel.ts`): one length-prefixed request per page over the
 * reader's standard input, one length-prefixed JSON answer over its standard output.
 *
 *   frame   = u32 big-endian payload length, then the payload
 *   request = u32 header length, header JSON { pageNumber, documentType }, then the page bytes
 *   answer  = JSON: { type: "hello", lockVerified, socketBlocked } once, then { ok, reading | code }
 */

/** The largest frame accepted: a page of 25,000,000 bytes plus its header. */
export const MAX_FRAME_BYTES = 26_000_000;

/** Encodes one page request as one frame. */
export function encodeRequest(pageNumber: number, documentType: string, page: Uint8Array): Buffer {
  const header = Buffer.from(JSON.stringify({ pageNumber, documentType }), "utf8");
  const frame = Buffer.alloc(8 + header.length + page.byteLength);
  frame.writeUInt32BE(4 + header.length + page.byteLength, 0);
  frame.writeUInt32BE(header.length, 4);
  header.copy(frame, 8);
  Buffer.from(page.buffer, page.byteOffset, page.byteLength).copy(frame, 8 + header.length);
  return frame;
}

/** Splits a byte stream into frame payloads; an oversized frame breaks the stream for good. */
export class FrameReader {
  private buffered = Buffer.alloc(0);
  private broken = false;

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

/** Decodes an answer payload; anything but a JSON object is malformed. */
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

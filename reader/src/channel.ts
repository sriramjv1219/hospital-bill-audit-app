/*
 * The reader side of the channel (bill-analysis security-design.md section 2). Mirrors
 * units/bill-analysis/reading/channel.ts; a test checks that the two agree.
 *
 *   frame   = u32 big-endian payload length, then the payload
 *   request = u32 header length, header JSON { pageNumber, documentType }, then the page bytes
 *   answer  = JSON
 */

/** The largest frame accepted: a page of 25,000,000 bytes plus its header. */
export const MAX_FRAME_BYTES = 26_000_000;

export interface PageRequest {
  readonly pageNumber: number;
  readonly documentType: string;
  readonly pageImage: Uint8Array;
}

/** Splits standard input into frames; an oversized frame breaks the stream. */
export class FrameReader {
  private buffered: Buffer = Buffer.alloc(0);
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

/** Reads one request frame; anything not of the request form is `undefined`. */
export function decodeRequest(payload: Buffer): PageRequest | undefined {
  if (payload.length < 4) return undefined;
  const headerLength = payload.readUInt32BE(0);
  if (headerLength > 4096 || 4 + headerLength > payload.length) return undefined;
  let header: unknown;
  try {
    header = JSON.parse(payload.subarray(4, 4 + headerLength).toString("utf8"));
  } catch {
    return undefined;
  }
  const h = header as { pageNumber?: unknown; documentType?: unknown };
  if (typeof h !== "object" || h === null) return undefined;
  if (
    typeof h.pageNumber !== "number" ||
    !Number.isInteger(h.pageNumber) ||
    h.pageNumber < 1 ||
    h.pageNumber > 1000
  ) {
    return undefined;
  }
  if (
    typeof h.documentType !== "string" ||
    h.documentType.length < 1 ||
    h.documentType.length > 64
  ) {
    return undefined;
  }
  return {
    pageNumber: h.pageNumber,
    documentType: h.documentType,
    pageImage: new Uint8Array(payload.subarray(4 + headerLength)),
  };
}

/** Encodes one answer as a frame. */
export function encodeAnswer(answer: unknown): Buffer {
  const payload = Buffer.from(JSON.stringify(answer), "utf8");
  const frame = Buffer.alloc(4 + payload.length);
  frame.writeUInt32BE(payload.length, 0);
  payload.copy(frame, 4);
  return frame;
}

/**
 * A minimal one-bit grayscale PNG writer. The image data is stored in uncompressed deflate
 * blocks and the checksums are computed here, so the bytes depend on nothing but the pixels
 * (no zlib version or CPU-specific compression path).
 */
import { type BitImage, packRows } from "./raster";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 as PNG chunks use it. */
export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Adler-32 as the zlib stream inside IDAT uses it. */
export function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  return ((b << 16) | a) >>> 0;
}

function u32(value: number): Uint8Array {
  return new Uint8Array([
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  ]);
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const typeBytes = new TextEncoder().encode(type);
  return concat([u32(data.length), typeBytes, data, u32(crc32(concat([typeBytes, data])))]);
}

/** A zlib stream of uncompressed ("stored") deflate blocks. */
export function storedZlib(raw: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [new Uint8Array([0x78, 0x01])];
  const BLOCK = 65_535;
  for (let offset = 0; offset < raw.length || offset === 0; offset += BLOCK) {
    const block = raw.subarray(offset, offset + BLOCK);
    const isFinal = offset + BLOCK >= raw.length ? 1 : 0;
    const len = block.length;
    parts.push(new Uint8Array([isFinal, len & 0xff, len >> 8, ~len & 0xff, (~len >> 8) & 0xff]));
    parts.push(block);
    if (raw.length === 0) break;
  }
  parts.push(u32(adler32(raw)));
  return concat(parts);
}

/** The image as PNG bytes (bit depth 1, grayscale, no interlace). */
export function encodePng(image: BitImage): Uint8Array {
  const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const header = concat([u32(image.width), u32(image.height), new Uint8Array([1, 0, 0, 0, 0])]);
  const rows = packRows(image).map((row) => concat([new Uint8Array([0]), row]));
  return concat([
    signature,
    chunk("IHDR", header),
    chunk("IDAT", storedZlib(concat(rows))),
    chunk("IEND", new Uint8Array(0)),
  ]);
}

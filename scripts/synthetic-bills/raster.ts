import { GLYPH_HEIGHT, GLYPH_WIDTH, glyphColumns, glyphShift } from "./font";

/**
 * A one-bit page image (1 = ink, 0 = paper) drawn with integer arithmetic only, so the same
 * input gives the same pixels on every machine. Used for the photo-like and scanned pages.
 */
export class BitImage {
  readonly pixels: Uint8Array;

  constructor(
    readonly width: number,
    readonly height: number,
  ) {
    this.pixels = new Uint8Array(width * height);
  }

  get(x: number, y: number): number {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return 0;
    return this.pixels[y * this.width + x];
  }

  set(x: number, y: number, ink: number): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    this.pixels[y * this.width + x] = ink;
  }

  fillRect(x: number, y: number, w: number, h: number): void {
    const left = Math.max(0, x);
    const right = Math.min(this.width, x + w);
    for (let row = Math.max(0, y); row < Math.min(this.height, y + h); row += 1) {
      this.pixels.fill(1, row * this.width + left, row * this.width + Math.max(left, right));
    }
  }

  /** Draws `text` with its top-left corner at (x, y); each font pixel is `scale` pixels. */
  drawText(x: number, y: number, text: string, scale: number): void {
    let cursor = x;
    for (const char of text) {
      const columns = glyphColumns(char);
      const top = y + glyphShift(char) * scale;
      for (let col = 0; col < GLYPH_WIDTH; col += 1) {
        for (let row = 0; row < GLYPH_HEIGHT; row += 1) {
          if ((columns[col] >> row) & 1) {
            this.fillRect(cursor + col * scale, top + row * scale, scale, scale);
          }
        }
      }
      cursor += (GLYPH_WIDTH + 1) * scale;
    }
  }
}

/** Width in pixels of `text` drawn at `scale`. */
export function textWidth(text: string, scale: number): number {
  return [...text].length * (GLYPH_WIDTH + 1) * scale;
}

/** A small deterministic random generator (mulberry32), seeded per page. */
export function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The image turned by `degrees` around its centre (nearest neighbour), as a phone photo of a
 * page held slightly askew. Angles are converted with a fixed table step, so the result does
 * not depend on the platform's floating-point library.
 */
export function rotate(image: BitImage, degrees: number): BitImage {
  const out = new BitImage(image.width, image.height);
  // 1/65536 fixed point; sin and cos are rounded once, then everything is integer arithmetic.
  const radians = (degrees * Math.PI) / 180;
  const sin = Math.round(Math.sin(radians) * 65536);
  const cos = Math.round(Math.cos(radians) * 65536);
  const cx = image.width >> 1;
  const cy = image.height >> 1;
  const { width, height } = image;
  const source = image.pixels;
  const target = out.pixels;
  for (let y = 0; y < height; y += 1) {
    const dy = y - cy;
    for (let x = 0; x < width; x += 1) {
      const dx = x - cx;
      const sx = cx + Math.round((dx * cos + dy * sin) / 65536);
      const sy = cy + Math.round((-dx * sin + dy * cos) / 65536);
      if (sx >= 0 && sy >= 0 && sx < width && sy < height) {
        target[y * width + x] = source[sy * width + sx];
      }
    }
  }
  return out;
}

/**
 * Adds photo-like noise: specks of ink on the paper at `specks` probability, and ink lost at
 * `dropout` probability, from a seeded generator.
 */
export function addNoise(image: BitImage, seed: number, specks: number, dropout: number): void {
  const random = seededRandom(seed);
  for (let i = 0; i < image.pixels.length; i += 1) {
    const roll = random();
    if (image.pixels[i] === 1) {
      if (roll < dropout) image.pixels[i] = 0;
    } else if (roll < specks) {
      image.pixels[i] = 1;
    }
  }
}

/**
 * The image packed as rows of bits, most significant bit first, with 1 for paper (white) and
 * 0 for ink, which is how both PNG grayscale and PDF DeviceGray read one-bit samples.
 */
export function packRows(image: BitImage): Uint8Array[] {
  const rowBytes = Math.ceil(image.width / 8);
  const rows: Uint8Array[] = [];
  const { width, pixels } = image;
  for (let y = 0; y < image.height; y += 1) {
    const row = new Uint8Array(rowBytes).fill(0xff);
    const start = y * width;
    for (let x = 0; x < width; x += 1) {
      if (pixels[start + x] === 1) row[x >> 3] &= ~(0x80 >> (x & 7));
    }
    rows.push(row);
  }
  return rows;
}

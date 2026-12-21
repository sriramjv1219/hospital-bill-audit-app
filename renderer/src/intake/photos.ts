/*
 * Photos in the intake modes (document-intake security-design section 8; NFR4.2, NFR7.10): JPEG,
 * PNG and WebP are decoded and saved again in the same format, so nothing the original carried
 * besides its pixels survives: no EXIF (location, camera, time), no XMP, no ICC-borne text, no
 * trailing bytes. The decoder applies the EXIF orientation, so the saved picture is upright. A
 * photo over 50 megapixels is refused before it is decoded, from the sizes in its own header.
 */
import { createCanvas, loadImage } from "@napi-rs/canvas";
import type { IntakeFormat } from "../../../contracts/server/renderer/protocol.ts";

/** The largest photo taken, in pixels (founder item: photos over 50 megapixels are refused). */
export const MAX_PHOTO_PIXELS = 50_000_000;
/** JPEG quality when saving again. */
export const JPEG_QUALITY = 90;

/** Width and height from a JPEG's frame header, a PNG's IHDR or a WebP's VP8, VP8L or VP8X. */
export function photoSize(
  format: Exclude<IntakeFormat, "pdf" | "heic">,
  bytes: Uint8Array,
): { width: number; height: number } | undefined {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (at: number, n: number) =>
    at + n <= bytes.length ? String.fromCharCode(...bytes.subarray(at, at + n)) : "";
  if (format === "png") {
    if (bytes.length < 24 || ascii(12, 4) !== "IHDR") return undefined;
    return { width: view.getUint32(16), height: view.getUint32(20) };
  }
  if (format === "webp") {
    const chunk = ascii(12, 4);
    if (chunk === "VP8X" && bytes.length >= 30) {
      const w = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const h = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      return { width: w, height: h };
    }
    if (chunk === "VP8L" && bytes.length >= 25) {
      const b = view.getUint32(21, true);
      return { width: (b & 0x3fff) + 1, height: ((b >> 14) & 0x3fff) + 1 };
    }
    if (chunk === "VP8 " && bytes.length >= 30) {
      return {
        width: view.getUint16(26, true) & 0x3fff,
        height: view.getUint16(28, true) & 0x3fff,
      };
    }
    return undefined;
  }
  // JPEG: walk the markers to the first start-of-frame.
  let at = 2;
  while (at + 9 < bytes.length) {
    if (bytes[at] !== 0xff) return undefined;
    const marker = bytes[at + 1];
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    const length = view.getUint16(at + 2);
    const isFrame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (isFrame) return { height: view.getUint16(at + 5), width: view.getUint16(at + 7) };
    if (length < 2) return undefined;
    at += 2 + length;
  }
  return undefined;
}

const MIME = { jpeg: "image/jpeg", png: "image/png", webp: "image/webp" } as const;

/** Draws decoded pixels and saves them as `as`, metadata-free. */
export async function saveAgain(
  source: Uint8Array,
  as: "jpeg" | "png" | "webp",
): Promise<Uint8Array | undefined> {
  let image;
  try {
    image = await loadImage(Buffer.from(source.buffer, source.byteOffset, source.byteLength));
  } catch {
    return undefined;
  }
  if (image.width < 1 || image.height < 1 || image.width * image.height > MAX_PHOTO_PIXELS)
    return undefined;
  const canvas = createCanvas(image.width, image.height);
  canvas.getContext("2d").drawImage(image, 0, 0);
  const saved =
    as === "jpeg"
      ? canvas.toBuffer(MIME.jpeg, JPEG_QUALITY)
      : as === "webp"
        ? canvas.toBuffer(MIME.webp, JPEG_QUALITY)
        : canvas.toBuffer(MIME.png);
  return new Uint8Array(saved);
}

/** Saves raw RGBA pixels as JPEG (the HEIC route). */
export function rgbaToJpeg(rgba: Uint8ClampedArray, width: number, height: number): Uint8Array {
  const canvas = createCanvas(width, height);
  const context = canvas.getContext("2d");
  const data = context.createImageData(width, height);
  data.data.set(rgba);
  context.putImageData(data, 0, 0);
  return new Uint8Array(canvas.toBuffer(MIME.jpeg, JPEG_QUALITY));
}

/** A photo saved again, or undefined when it is too large or does not decode. */
export async function photoRoute(
  format: "jpeg" | "png" | "webp",
  bytes: Uint8Array,
): Promise<Uint8Array | undefined> {
  const size = photoSize(format, bytes);
  if (!size || size.width < 1 || size.height < 1) return undefined;
  if (size.width * size.height > MAX_PHOTO_PIXELS) return undefined;
  return saveAgain(bytes, format);
}

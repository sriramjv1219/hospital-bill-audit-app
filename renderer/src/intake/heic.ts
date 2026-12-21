/*
 * HEIC/HEIF photos (document-intake security-design section 8; Q4): decoded with libheif from the
 * pinned `libheif-js` 1.23.7 (libheif 1.23.7, LGPL-3.0; its notices ship beside it in
 * node_modules/libheif-js) and saved as JPEG, so no HEIF box, EXIF or depth map survives. The
 * image's own transformations (rotation, mirroring) are applied by libheif. A photo over
 * 50 megapixels is refused from its handle's size, before its pixels are decoded.
 */
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { MAX_PHOTO_PIXELS, rgbaToJpeg } from "./photos.ts";

interface HeifImage {
  get_width(): number;
  get_height(): number;
  display(
    target: { data: Uint8ClampedArray; width: number; height: number },
    done: (result: { data: Uint8ClampedArray } | null) => void,
  ): void;
  free?(): void;
}
interface Libheif {
  HeifDecoder: new () => { decode(bytes: Uint8Array): HeifImage[] };
  ready?: Promise<unknown>;
}

let lib: Libheif | undefined;

async function load(): Promise<Libheif> {
  if (lib) return lib;
  const require = createRequire(import.meta.url);
  const dir = path.dirname(require.resolve("libheif-js/package.json"));
  const wasmBinary = fs.readFileSync(path.join(dir, "libheif-wasm", "libheif.wasm"));
  const factory = require(path.join(dir, "libheif-wasm", "libheif.js")) as (
    options: Record<string, unknown>,
  ) => Libheif | Promise<Libheif>;
  const { log, error } = console;
  const silent = () => undefined;
  console.log = silent;
  console.error = silent;
  try {
    const loaded = await factory({ wasmBinary, print: silent, printErr: silent });
    if (loaded.ready) await loaded.ready;
    lib = loaded;
    return loaded;
  } finally {
    console.log = log;
    console.error = error;
  }
}

/** The primary image as JPEG, or undefined when it does not decode or is too large. */
export async function heicRoute(bytes: Uint8Array): Promise<Uint8Array | undefined> {
  const heif = await load();
  let images: HeifImage[];
  try {
    images = new heif.HeifDecoder().decode(bytes);
  } catch {
    return undefined;
  }
  const image = images[0];
  if (!image) return undefined;
  try {
    const width = image.get_width();
    const height = image.get_height();
    if (width < 1 || height < 1 || width * height > MAX_PHOTO_PIXELS) return undefined;
    const data = new Uint8ClampedArray(width * height * 4);
    const shown = await new Promise<{ data: Uint8ClampedArray } | null>((resolve) =>
      image.display({ data, width, height }, resolve),
    );
    return shown ? rgbaToJpeg(shown.data, width, height) : undefined;
  } finally {
    for (const each of images) each.free?.();
  }
}

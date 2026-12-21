// Photos in both forms (document-intake code-generation Step 16; NFR4.2; security-design section 8):
// a JPEG with each EXIF orientation comes back upright, a JPEG with location data comes back with
// none, PNG and WebP are saved again in their own format, and a photo over 50 megapixels is
// refused from its header without being decoded. Synthetic photos only.
import {
  jpegWithExif,
  oversizePngHeader,
  photo,
  SYNTHETIC_GPS_MARK,
} from "@/scripts/document-intake/make-fixtures";
import { cut, describeForms, keysBesidesOriginal } from "./intakeHarness";

jest.setTimeout(300_000);

/** Width and height from a JPEG's first frame header. */
function jpegSize(bytes: Uint8Array): { width: number; height: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 2;
  while (at < bytes.length) {
    const marker = bytes[at + 1];
    const length = view.getUint16(at + 2);
    if (marker >= 0xc0 && marker <= 0xc3)
      return { height: view.getUint16(at + 5), width: view.getUint16(at + 7) };
    at += 2 + length;
  }
  throw new Error("no frame header");
}

const hasExif = (bytes: Uint8Array) =>
  Buffer.from(bytes).includes(Buffer.from("Exif\0\0", "latin1"));

describeForms("photos", (form) => {
  for (const orientation of [1, 2, 3, 4, 5, 6, 7, 8]) {
    it(`comes back upright from EXIF orientation ${orientation}, with no EXIF`, async () => {
      const { answer, parts } = await cut(form.transport(), jpegWithExif(orientation));
      expect(answer.outcome).toMatchObject({ kind: "ok", format: "jpeg", pageCount: 1 });
      expect(parts).toHaveLength(1);
      const size = jpegSize(parts[0]);
      // The original is 80 x 40; orientations 5 to 8 turn it a quarter.
      expect(size).toEqual(
        orientation >= 5 ? { width: 40, height: 80 } : { width: 80, height: 40 },
      );
      expect(hasExif(parts[0])).toBe(false);
    });
  }

  it("drops location data and the camera fields", async () => {
    const original = jpegWithExif(1, true);
    expect(Buffer.from(original).includes(Buffer.from(SYNTHETIC_GPS_MARK))).toBe(true);
    const { parts } = await cut(form.transport(), original);
    expect(Buffer.from(parts[0]).includes(Buffer.from(SYNTHETIC_GPS_MARK))).toBe(false);
    expect(hasExif(parts[0])).toBe(false);
  });

  it("saves PNG and WebP again in their own format", async () => {
    const png = await cut(form.transport(), photo("png"));
    expect(png.answer.outcome).toMatchObject({ kind: "ok", format: "png" });
    expect(Buffer.from(png.parts[0]).subarray(1, 4).toString("latin1")).toBe("PNG");
    const webp = await cut(form.transport(), photo("webp"));
    expect(webp.answer.outcome).toMatchObject({ kind: "ok", format: "webp" });
    expect(Buffer.from(webp.parts[0]).subarray(8, 12).toString("latin1")).toBe("WEBP");
  });

  it("inspects a photo as one page with no part", async () => {
    const { answer, store } = await cut(form.transport(), photo("jpeg"), {
      mode: "intake-inspect",
    });
    expect(answer.outcome).toMatchObject({ kind: "ok", format: "jpeg", pageCount: 1, parts: [] });
    expect(keysBesidesOriginal(store)).toEqual([]);
  });

  it("refuses a photo over 50 megapixels from its header", async () => {
    const started = Date.now();
    const { answer, store } = await cut(form.transport(), oversizePngHeader(8000, 7000));
    expect(answer.outcome).toEqual({ kind: "damaged" });
    expect(keysBesidesOriginal(store)).toEqual([]);
    expect(Date.now() - started).toBeLessThan(20_000);
  });

  it("refuses a photo that does not decode", async () => {
    const broken = photo("jpeg").slice(0, 60);
    const { answer } = await cut(form.transport(), broken);
    expect(answer.outcome).toEqual({ kind: "damaged" });
  });
});

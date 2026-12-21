// Synthetic fixtures for document-intake's tests (code-generation Steps 15 and 16). Every file is
// made here from made-up content carrying the synthetic notice; no real bill is ever used:
//   - the 2-page active-content PDF and its encrypted copy (the qpdf route test);
//   - text PDFs of any page count, padded to an exact size (large ones are made at test time);
//   - the 12-page "FINAL BILL" PDF and a shuffled copy;
//   - the producer-style PDFs: word-processor tagged, browser print, report writer with /PieceInfo,
//     scanned (a picture only) and form fields;
//   - an owner-password-only PDF;
//   - photos: JPEG with each EXIF orientation and with location data, PNG and WebP;
//   - a HEIC photo, made from a synthetic PNG by macOS `sips` when this script runs on macOS (the
//     committed copy is used elsewhere; libheif-js decodes only);
//   - a renamed .docx and a ZIP.
//   npm run document-intake:fixtures    writes tests/fixtures/synthetic/document-intake/
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { createCanvas } from "@napi-rs/canvas";

/** The notice every synthetic document carries. */
export const SYNTHETIC_NOTICE = "SYNTHETIC TEST DOCUMENT - NOT A REAL BILL";

/** The pinned qpdf build, as installed at the root (the same exact version as the renderer's). */
export const QPDF_DIR = path.join(
  path.dirname(require.resolve("@neslinesli93/qpdf-wasm/package.json")),
  "dist",
);

/** The forbidden keys of security-design section 7 step 5, as qpdf's JSON names them. */
export const FORBIDDEN_KEYS = [
  "/JS",
  "/JavaScript",
  "/OpenAction",
  "/AA",
  "/Launch",
  "/URI",
  "/EmbeddedFile",
  "/RichMedia",
  "/XFA",
  "/AcroForm",
] as const;

/** Builds a PDF from object bodies 1..n with a correct cross-reference table. */
export function pdfFromObjects(objects: readonly string[]): Uint8Array {
  let out = "%PDF-1.7\n";
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets[i] = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const o of offsets) out += `${String(o).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Uint8Array.from(Buffer.from(out, "latin1"));
}

const stream = (content: string) =>
  `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;

/**
 * A 2-page synthetic PDF with every kind of active content the cleaning must remove: a document
 * open action with JavaScript, a JavaScript name tree, an embedded file, a document and a page
 * additional action, a link annotation with a URI action and one with a launch action.
 */
export function activeContentPdf(): Uint8Array {
  const page1 = `BT /F1 16 Tf 72 760 Td (FINAL BILL) Tj 0 -24 Td (${SYNTHETIC_NOTICE}) Tj ET`;
  const page2 = `BT /F1 16 Tf 72 760 Td (PAGE TWO) Tj 0 -24 Td (${SYNTHETIC_NOTICE}) Tj ET`;
  const attachment = "synthetic attachment";
  return pdfFromObjects([
    "<< /Type /Catalog /Pages 2 0 R /OpenAction 9 0 R /Names << /JavaScript 10 0 R /EmbeddedFiles 12 0 R >> /AA << /WC 9 0 R >> >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 7 0 R >> >> /Contents 5 0 R /Annots [8 0 R 14 0 R] /AA << /O 9 0 R >> >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 7 0 R >> >> /Contents 6 0 R >>",
    stream(page1),
    stream(page2),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Annot /Subtype /Link /Rect [72 700 300 720] /A << /S /URI /URI (http://example.invalid/) >> >>",
    "<< /S /JavaScript /JS (app.alert\\(1\\)) >>",
    "<< /Names [(a) 9 0 R] >>",
    `<< /Type /EmbeddedFile /Length ${attachment.length} >>\nstream\n${attachment}\nendstream`,
    "<< /Names [(x.txt) 13 0 R] >>",
    "<< /Type /Filespec /F (x.txt) /EF << /F 11 0 R >> >>",
    "<< /Type /Annot /Subtype /Link /Rect [72 600 300 620] /A << /S /Launch /F (calc.exe) >> >>",
  ]);
}

interface QpdfModule {
  FS: { writeFile(p: string, d: Uint8Array): void; readFile(p: string): Uint8Array };
  callMain(args: string[]): number;
}

/**
 * Loads the renderer's pinned qpdf build. The package is published as CommonJS inside a
 * `"type": "module"` package, so its source is evaluated as CommonJS here, as a bundler would.
 */
export async function loadQpdf(dir: string = QPDF_DIR): Promise<QpdfModule> {
  const file = path.join(dir, "qpdf.js");
  const source = readFileSync(file, "utf8");
  const holder = { exports: {} as unknown };
  new Function("module", "exports", "require", "__filename", "__dirname", source)(
    holder,
    holder.exports,
    require,
    file,
    dir,
  );
  const factory = holder.exports as (options: Record<string, unknown>) => Promise<QpdfModule>;
  return factory({
    locateFile: () => path.join(dir, "qpdf.wasm"),
    print: () => undefined,
    printErr: () => undefined,
  });
}

/** Encrypts a PDF with a user and an owner password (AES-256), with qpdf, outside any sandbox. */
export async function encryptPdf(
  pdf: Uint8Array,
  user: string,
  owner: string,
): Promise<Uint8Array> {
  const q = await loadQpdf();
  q.FS.writeFile("/in.pdf", pdf);
  let rc: number;
  try {
    rc = q.callMain(["--encrypt", user, owner, "256", "--", "/in.pdf", "/out.pdf"]);
  } catch (error) {
    rc =
      typeof (error as { status?: number })?.status === "number"
        ? (error as { status: number }).status
        : 1;
  }
  if (rc !== 0) throw new Error(`qpdf --encrypt answered ${rc}`);
  return q.FS.readFile("/out.pdf").slice();
}

/** The synthetic passwords of the route test fixture. */
export const ROUTE_USER_PASSWORD = "synthetic-user-pw";
export const ROUTE_OWNER_PASSWORD = "synthetic-owner-pw";

const pdfText = (text: string) => text.replace(/[\\()]/g, (c) => `\\${c}`);

/** The content stream of one text page. */
function pageText(lines: readonly string[]): string {
  const body = lines.map((l, i) => `${i === 0 ? "" : "0 -22 Td "}(${pdfText(l)}) Tj`).join(" ");
  return `BT /F1 14 Tf 72 780 Td ${body} ET`;
}

/** The text each page of `textPdf` carries, for the checks that parts keep their text. */
export function pageLines(page: number, pages: number, title = "FINAL BILL"): string[] {
  return [
    page === 1 ? title : `CONTINUED PAGE ${page}`,
    `PAGE ${page} OF ${pages}`,
    SYNTHETIC_NOTICE,
  ];
}

/**
 * A text PDF of `pages` pages, page 1 titled `title`. With `bytes`, an unreferenced padding stream
 * makes the file exactly that size (qpdf drops it when splitting). `order` gives the printed page
 * numbers in file order, and `total` the printed total ("PAGE n OF total", `pages` by default), so
 * a bill with a page missing can be made (document-intake Step 50).
 */
export function textPdf(
  pages: number,
  options: {
    readonly title?: string;
    readonly bytes?: number;
    readonly order?: readonly number[];
    readonly total?: number;
  } = {},
): Uint8Array {
  const order = options.order ?? Array.from({ length: pages }, (_, i) => i + 1);
  const objects: string[] = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${order.map((_, i) => `${4 + i * 2} 0 R`).join(" ")}] /Count ${pages} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  order.forEach((page, i) => {
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`,
      stream(pageText(pageLines(page, options.total ?? pages, options.title))),
    );
  });
  if (options.bytes === undefined) return pdfFromObjects(objects);
  const base = pdfFromObjects([...objects, stream("")]).byteLength;
  const room = options.bytes - base;
  if (room < 0) throw new Error("the requested size is too small for the pages");
  // The padding stream's /Length grows with its digit count; adjust until the size is exact.
  for (let pad = room; pad >= Math.max(0, room - 16); pad -= 1) {
    const file = pdfFromObjects([...objects, stream("%".repeat(pad))]);
    if (file.byteLength === options.bytes) return file;
  }
  throw new Error("could not pad to the exact size");
}

const compressed = (dictionary: string, content: string) => {
  const data = deflateSync(Buffer.from(content, "latin1"));
  return Buffer.concat([
    Buffer.from(
      `<< ${dictionary} /Filter /FlateDecode /Length ${data.byteLength} >>\nstream\n`,
      "latin1",
    ),
    data,
    Buffer.from("\nendstream", "latin1"),
  ]).toString("latin1");
};

/** A word-processor style PDF: tagged, with a structure tree and marked content. */
export function taggedPdf(): Uint8Array {
  return pdfFromObjects([
    "<< /Type /Catalog /Pages 2 0 R /MarkInfo << /Marked true >> /StructTreeRoot 6 0 R /Lang (en) >>",
    "<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R /StructParents 0 /Tabs /S >>",
    stream(`/P << /MCID 0 >> BDC ${pageText(pageLines(1, 1, "FINAL BILL"))} EMC`),
    "<< /Type /StructTreeRoot /K 7 0 R /ParentTree 8 0 R >>",
    "<< /Type /StructElem /S /P /P 6 0 R /Pg 4 0 R /K 0 >>",
    "<< /Nums [0 [7 0 R]] >>",
  ]);
}

/** A browser-print style PDF: compressed content and a producer string. */
export function browserPrintPdf(): Uint8Array {
  const file = pdfFromObjects([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R >>",
    compressed("", pageText(pageLines(1, 1, "INTERIM BILL"))),
    "<< /Producer (Synthetic Browser PDF) /Creator (Synthetic Browser) >>",
  ]);
  return addInfo(file, 6);
}

/** A report-writer style PDF: page /PieceInfo and /LastModified. */
export function reportWriterPdf(): Uint8Array {
  const file = pdfFromObjects([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R /PieceInfo << /SyntheticReport << /LastModified (D:20260101000000Z) /Private (synthetic) >> >> /LastModified (D:20260101000000Z) >>",
    stream(pageText(pageLines(1, 1, "FINAL BILL"))),
    "<< /Producer (Synthetic Report Writer) >>",
  ]);
  return addInfo(file, 6);
}

/** A scanned-style PDF: one picture, no text. */
export function scannedPdf(): Uint8Array {
  const canvas = createCanvas(120, 160);
  const g = canvas.getContext("2d");
  g.fillStyle = "#f4f4f4";
  g.fillRect(0, 0, 120, 160);
  g.fillStyle = "#222";
  g.fillRect(10, 10, 100, 6);
  const jpeg = canvas.toBuffer("image/jpeg", 80);
  const image = Buffer.concat([
    Buffer.from(
      `<< /Type /XObject /Subtype /Image /Width 120 /Height 160 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.byteLength} >>\nstream\n`,
      "latin1",
    ),
    jpeg,
    Buffer.from("\nendstream", "latin1"),
  ]).toString("latin1");
  return pdfFromObjects([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 360 480] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>",
    image,
    stream("q 360 0 0 480 0 0 cm /Im1 Do Q"),
  ]);
}

/** A one-page PDF with a URI link annotation. */
export function uriLinkPdf(): Uint8Array {
  return pdfFromObjects([
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R /Annots [6 0 R] >>",
    stream(pageText(pageLines(1, 1, "FINAL BILL"))),
    "<< /Type /Annot /Subtype /Link /Rect [72 700 300 720] /A << /S /URI /URI (http://example.invalid/synthetic) >> >>",
  ]);
}

/** A PDF with a form: a text field and its widget (removed by cleaning, the page kept). */
export function formFieldsPdf(): Uint8Array {
  return pdfFromObjects([
    "<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [6 0 R] /NeedAppearances true >> >>",
    "<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents 5 0 R /Annots [6 0 R] >>",
    stream(pageText(pageLines(1, 1, "DISCHARGE SUMMARY"))),
    "<< /Type /Annot /Subtype /Widget /FT /Tx /T (synthetic_field) /V (synthetic) /Rect [72 600 300 620] /P 4 0 R >>",
  ]);
}

/** Adds an /Info entry pointing at object `info` to a PDF made by pdfFromObjects. */
function addInfo(file: Uint8Array, info: number): Uint8Array {
  const text = Buffer.from(file).toString("latin1");
  return Uint8Array.from(
    Buffer.from(text.replace("/Root 1 0 R >>", `/Root 1 0 R /Info ${info} 0 R >>`), "latin1"),
  );
}

/** A synthetic photo drawn on a canvas, as `format`. */
export function photo(format: "jpeg" | "png" | "webp", width = 80, height = 40): Uint8Array {
  const canvas = createCanvas(width, height);
  const g = canvas.getContext("2d");
  g.fillStyle = "#c00";
  g.fillRect(0, 0, width / 2, height);
  g.fillStyle = "#00c";
  g.fillRect(width / 2, 0, width / 2, height);
  const mime = format === "jpeg" ? "image/jpeg" : format === "webp" ? "image/webp" : "image/png";
  return new Uint8Array(
    format === "png" ? canvas.toBuffer("image/png") : canvas.toBuffer(mime as "image/jpeg", 90),
  );
}

/** A latitude written into the location fixture (made up). */
export const SYNTHETIC_GPS_MARK = "SYNTHETIC-GPS";

/**
 * A JPEG with an EXIF segment holding `orientation` (1 to 8) and, when `location`, GPS
 * coordinates and a camera make that must not survive.
 */
export function jpegWithExif(orientation: number, location = false): Uint8Array {
  const jpeg = photo("jpeg", 80, 40);
  // A big-endian TIFF header with IFD0: Orientation, Make, and a GPS IFD pointer when asked.
  const entries: number[][] = [];
  const extra: number[] = [];
  const make = Buffer.from(`${SYNTHETIC_GPS_MARK}\0`, "latin1");
  const count = location ? 3 : 1;
  const ifd0Size = 2 + count * 12 + 4;
  const dataAt = 8 + ifd0Size;
  const u16 = (n: number) => [(n >> 8) & 255, n & 255];
  const u32 = (n: number) => [(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255];
  entries.push([...u16(0x0112), ...u16(3), ...u32(1), ...u16(orientation), 0, 0]);
  if (location) {
    entries.push([...u16(0x010f), ...u16(2), ...u32(make.length), ...u32(dataAt)]);
    extra.push(...make);
    const gpsAt = dataAt + extra.length;
    entries.push([...u16(0x8825), ...u16(4), ...u32(1), ...u32(gpsAt)]);
    // GPS IFD: latitude ref "N" and a latitude of 12/1, 34/1, 56/1.
    const rationalAt = gpsAt + 2 + 2 * 12 + 4;
    extra.push(...u16(2));
    extra.push(...u16(0x0001), ...u16(2), ...u32(2), 0x4e, 0, 0, 0);
    extra.push(...u16(0x0002), ...u16(5), ...u32(3), ...u32(rationalAt));
    extra.push(...u32(0));
    for (const n of [12, 34, 56]) extra.push(...u32(n), ...u32(1));
  }
  const tiff = Buffer.from([
    0x4d,
    0x4d,
    0x00,
    0x2a,
    ...u32(8),
    ...u16(count),
    ...entries.flat(),
    ...u32(0),
    ...extra,
  ]);
  const payload = Buffer.concat([Buffer.from("Exif\0\0", "latin1"), tiff]);
  const app1 = Buffer.concat([Buffer.from([0xff, 0xe1, ...u16(payload.length + 2)]), payload]);
  return Uint8Array.from(Buffer.concat([jpeg.subarray(0, 2), app1, jpeg.subarray(2)]));
}

/** A PNG header claiming `width` x `height`, for the 50-megapixel refusal (never decoded). */
export function oversizePngHeader(width: number, height: number): Uint8Array {
  const png = Buffer.from(photo("png", 8, 8));
  png.writeUInt32BE(width, 16);
  png.writeUInt32BE(height, 20);
  return Uint8Array.from(png);
}

/** A ZIP file with one entry (made by hand; also the body of the renamed .docx). */
export function zipFile(entry = "[Content_Types].xml", content = SYNTHETIC_NOTICE): Uint8Array {
  const name = Buffer.from(entry, "latin1");
  const data = Buffer.from(content, "latin1");
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28);
  const centralAt = local.length + name.length + data.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(centralAt, 16);
  return Uint8Array.from(Buffer.concat([local, name, data, central, name, end]));
}

/** The committed HEIC fixture's path. */
export const HEIC_FIXTURE = path.join(
  process.cwd(),
  "tests",
  "fixtures",
  "synthetic",
  "document-intake",
  "photo-synthetic.heic",
);

/** Makes a HEIC photo from a synthetic PNG with macOS `sips`, or answers undefined elsewhere. */
export function heicWithSips(): Uint8Array | undefined {
  if (process.platform !== "darwin" || !existsSync("/usr/bin/sips")) return undefined;
  const dir = mkdtempSync(path.join(tmpdir(), "di-heic-"));
  try {
    const png = path.join(dir, "in.png");
    const heic = path.join(dir, "out.heic");
    writeFileSync(png, photo("png", 96, 64));
    const made = spawnSync("/usr/bin/sips", ["-s", "format", "heic", png, "--out", heic], {
      encoding: "utf8",
    });
    return made.status === 0 && existsSync(heic) ? new Uint8Array(readFileSync(heic)) : undefined;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main(): Promise<void> {
  const dir = path.join(process.cwd(), "tests", "fixtures", "synthetic", "document-intake");
  mkdirSync(dir, { recursive: true });
  const plain = activeContentPdf();
  writeFileSync(path.join(dir, "active-content-2-pages.pdf"), plain);
  writeFileSync(
    path.join(dir, "active-content-2-pages-encrypted.pdf"),
    await encryptPdf(plain, ROUTE_USER_PASSWORD, ROUTE_OWNER_PASSWORD),
  );
  const twelve = textPdf(12);
  writeFileSync(path.join(dir, "final-bill-12-pages.pdf"), twelve);
  writeFileSync(
    path.join(dir, "final-bill-12-pages-shuffled.pdf"),
    textPdf(12, { order: [1, 3, 2, 4, 5, 6, 7, 8, 9, 10, 12, 11] }),
  );
  writeFileSync(path.join(dir, "producer-tagged.pdf"), taggedPdf());
  writeFileSync(path.join(dir, "producer-browser-print.pdf"), browserPrintPdf());
  writeFileSync(path.join(dir, "producer-report-writer.pdf"), reportWriterPdf());
  writeFileSync(path.join(dir, "producer-scanned.pdf"), scannedPdf());
  writeFileSync(path.join(dir, "producer-form-fields.pdf"), formFieldsPdf());
  writeFileSync(
    path.join(dir, "owner-password-only.pdf"),
    await encryptPdf(textPdf(2), "", ROUTE_OWNER_PASSWORD),
  );
  writeFileSync(path.join(dir, "photo-location.jpg"), jpegWithExif(1, true));
  writeFileSync(path.join(dir, "photo-orientation-6.jpg"), jpegWithExif(6));
  writeFileSync(path.join(dir, "photo.png"), photo("png"));
  writeFileSync(path.join(dir, "photo.webp"), photo("webp"));
  writeFileSync(path.join(dir, "renamed-document.docx"), zipFile());
  writeFileSync(path.join(dir, "archive.zip"), zipFile("synthetic.txt"));
  const heic = heicWithSips();
  if (heic) writeFileSync(HEIC_FIXTURE, heic);
  else console.log("HEIC fixture kept as committed (sips is macOS only)");
  console.log(`document-intake fixtures written to ${path.relative(process.cwd(), dir)}`);
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "failed");
    process.exitCode = 1;
  });
}

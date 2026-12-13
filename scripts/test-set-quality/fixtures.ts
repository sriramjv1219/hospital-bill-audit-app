/**
 * Builders of the test set's synthetic fixture files (test-set-quality code-generation Steps 16 and
 * 17): small PNG pages and one-page PDF pages carrying the synthetic notice, the crafted PDFs of the
 * renderer isolation tests written as plain PDF objects, a two-page PDF, an encrypted PDF, and large
 * pages made at test time. Every builder is pure: the same arguments always give the same bytes,
 * and nothing here reads a clock, a font or a file. No real bill is ever involved.
 */
import { createDeflate } from "node:zlib";
import { crc32 } from "../synthetic-bills/png";
import { SYNTHETIC_NOTICE } from "../synthetic-bills/testset/writer";

export { SYNTHETIC_NOTICE };

const latin1 = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0) & 0xff);

/** A PDF made of plain objects; `trailer` adds entries to the trailer dictionary. */
export function buildPdf(objects: readonly (string | Uint8Array)[], trailer = ""): Uint8Array {
  const parts: Uint8Array[] = [latin1("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n")];
  let length = parts[0]!.byteLength;
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(length);
    const head = latin1(`${i + 1} 0 obj\n`);
    const content = typeof body === "string" ? latin1(body) : body;
    const tail = latin1("\nendobj\n");
    parts.push(head, content, tail);
    length += head.byteLength + content.byteLength + tail.byteLength;
  });
  const xref =
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("") +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${trailer}>>\nstartxref\n${length}\n%%EOF\n`;
  parts.push(latin1(xref));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

const stream = (dict: string, data: string) =>
  `<< ${dict} /Length ${data.length} >>\nstream\n${data}\nendstream`;
const escape = (text: string) => text.replace(/[\\()]/g, (c) => `\\${c}`);
const noticeText = (y: number, text = SYNTHETIC_NOTICE) =>
  `BT /F1 12 Tf 40 ${y} Td (${escape(text)}) Tj ET`;
const HELVETICA = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";

/** The objects of `pages` A4 pages with the synthetic notice and a line of made-up text each. */
function pageObjects(pages: number, catalogExtra = "", pageExtra = "", extraLines = ""): string[] {
  // 1 catalog, 2 pages, 3 font, then per page: page object and its content.
  const kids = Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(" ");
  const objects = [
    `<< /Type /Catalog /Pages 2 0 R ${catalogExtra}>>`,
    `<< /Type /Pages /Kids [${kids}] /Count ${pages} >>`,
    HELVETICA,
  ];
  for (let i = 0; i < pages; i += 1) {
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${5 + i * 2} 0 R /Resources << /Font << /F1 3 0 R >> >> ${pageExtra}>>`,
    );
    objects.push(
      stream(
        "",
        `${noticeText(800)}\n${noticeText(760, `Made-up test bill, page ${i + 1}`)}\n${extraLines}`,
      ),
    );
  }
  return objects;
}

/** A one-page PDF page with the synthetic notice. */
export function onePagePdf(): Uint8Array {
  return buildPdf(pageObjects(1));
}

/** A PDF of `pages` pages (the two-page refusal, and a 60-page original). */
export function multiPagePdf(pages: number): Uint8Array {
  return buildPdf(pageObjects(pages));
}

/** A PDF that runs JavaScript when opened (OpenAction). */
export function javascriptPdf(): Uint8Array {
  const objects = pageObjects(1, "/OpenAction 6 0 R ");
  objects.push("<< /Type /Action /S /JavaScript /JS (app.alert\\('synthetic'\\);) >>");
  return buildPdf(objects);
}

/** A PDF with a launch action. */
export function launchActionPdf(): Uint8Array {
  const objects = pageObjects(1, "/OpenAction 6 0 R ");
  objects.push("<< /Type /Action /S /Launch /F (synthetic.exe) >>");
  return buildPdf(objects);
}

/** A PDF with an embedded file. */
export function embeddedFilePdf(): Uint8Array {
  const objects = pageObjects(
    1,
    "/Names << /EmbeddedFiles << /Names [(synthetic.txt) 6 0 R] >> >> ",
  );
  objects.push("<< /Type /Filespec /F (synthetic.txt) /EF << /F 7 0 R >> >>");
  objects.push(stream("/Type /EmbeddedFile", SYNTHETIC_NOTICE));
  return buildPdf(objects);
}

/** A PDF with an XFA form. */
export function xfaPdf(): Uint8Array {
  const objects = pageObjects(1, "/AcroForm << /Fields [] /XFA 6 0 R >> ");
  objects.push(
    stream(
      "",
      `<xdp:xdp xmlns:xdp="http://ns.adobe.com/xdp/"><template>${SYNTHETIC_NOTICE}</template></xdp:xdp>`,
    ),
  );
  return buildPdf(objects);
}

/** A PDF with an embedded font program that is not a real font (it must render without running anything). */
export function embeddedFontPdf(): Uint8Array {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
    "<< /Type /Font /Subtype /TrueType /BaseFont /SyntheticFont /FirstChar 32 /LastChar 126 /FontDescriptor 6 0 R >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 5 0 R /Resources << /Font << /F1 3 0 R >> >> >>",
    stream("", noticeText(800)),
    "<< /Type /FontDescriptor /FontName /SyntheticFont /Flags 32 /FontBBox [0 0 1000 1000] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 /FontFile2 7 0 R >>",
    stream("", "not a font program; synthetic bytes for the renderer isolation tests"),
  ];
  return buildPdf(objects);
}

/** A PDF encrypted with a user password nobody knows (Standard security handler, revision 2). */
export function encryptedPdf(): Uint8Array {
  const objects = pageObjects(1);
  objects.push(
    `<< /Filter /Standard /V 1 /R 2 /Length 40 /P -44 /O <${"5a".repeat(32)}> /U <${"a5".repeat(32)}> >>`,
  );
  return buildPdf(
    objects,
    `/Encrypt ${objects.length} 0 R /ID [<${"01".repeat(16)}> <${"01".repeat(16)}>] `,
  );
}

/**
 * A page whose one image decodes to 2 GiB of pixels from about 2 MB of compressed zeros (the memory
 * bomb). Made at test time and never committed.
 */
export async function memoryBombPdf(side = 27_000): Promise<Uint8Array> {
  const raw = side * side * 3;
  const deflate = createDeflate({ level: 9 });
  const parts: Buffer[] = [];
  deflate.on("data", (c: Buffer) => parts.push(c));
  const done = new Promise<void>((resolve, reject) => {
    deflate.on("end", resolve);
    deflate.on("error", reject);
  });
  const zeros = Buffer.alloc(16 * 1024 * 1024);
  for (let left = raw; left > 0; left -= zeros.length) {
    const piece = left >= zeros.length ? zeros : zeros.subarray(0, left);
    if (!deflate.write(piece)) await new Promise((r) => deflate.once("drain", r));
  }
  deflate.end();
  await done;
  const data = Buffer.concat(parts);
  const objects: (string | Uint8Array)[] = pageObjects(
    1,
    "",
    "",
    "q 500 0 0 700 40 40 cm /Im1 Do Q",
  );
  objects[3] = (objects[3] as string).replace(
    "/Font << /F1 3 0 R >>",
    "/Font << /F1 3 0 R >> /XObject << /Im1 6 0 R >>",
  );
  const head = latin1(
    `<< /Type /XObject /Subtype /Image /Width ${side} /Height ${side} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${data.byteLength} >>\nstream\n`,
  );
  const tail = latin1("\nendstream");
  const body = new Uint8Array(head.byteLength + data.byteLength + tail.byteLength);
  body.set(head, 0);
  body.set(data, head.byteLength);
  body.set(tail, head.byteLength + data.byteLength);
  objects.push(body);
  return buildPdf(objects);
}

/** A page of `operations` tiny filled paths: slow to draw, for the timeout test. */
export function slowPagePdf(operations = 400_000): Uint8Array {
  const lines: string[] = [];
  for (let i = 0; i < operations; i += 1) lines.push(`${i % 500} ${(i * 7) % 800} 1 1 re f`);
  return buildPdf(pageObjects(1, "", "", lines.join("\n")));
}

/** A one-page PDF padded with a comment to `bytes` bytes (the 1, 5 and 25 MB timing pages). */
export function paddedPdf(bytes: number): Uint8Array {
  const base = onePagePdf();
  if (bytes <= base.byteLength) return base;
  const filler = `% ${"0".repeat(Math.max(0, bytes - base.byteLength - 4))}\n`;
  const objects = pageObjects(1);
  objects[4] = stream("", `${noticeText(800)}\n${filler}`);
  return buildPdf(objects);
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.byteLength);
  out.set(latin1(type), 4);
  out.set(data, 8);
  view.setUint32(8 + data.byteLength, crc32(out.subarray(4, 8 + data.byteLength)));
  return out;
}

/**
 * A small grey PNG page of `width` x `height` pixels with the synthetic notice in a tEXt chunk. The
 * image data is stored deflate blocks, so the bytes depend only on the size.
 */
export function syntheticPng(width = 64, height = 32): Uint8Array {
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 0; // greyscale
  const raw = new Uint8Array((width + 1) * height).fill(0xee);
  for (let y = 0; y < height; y += 1) raw[y * (width + 1)] = 0;
  // zlib header, stored blocks of at most 65,535 bytes, Adler-32.
  const blocks: Uint8Array[] = [Uint8Array.of(0x78, 0x01)];
  for (let at = 0; at < raw.length; at += 65_535) {
    const piece = raw.subarray(at, Math.min(raw.length, at + 65_535));
    const head = new Uint8Array(5);
    head[0] = at + 65_535 >= raw.length ? 1 : 0;
    new DataView(head.buffer).setUint16(1, piece.length, true);
    new DataView(head.buffer).setUint16(3, ~piece.length & 0xffff, true);
    blocks.push(head, piece);
  }
  let a = 1;
  let b = 0;
  for (const byte of raw) {
    a = (a + byte) % 65_521;
    b = (b + a) % 65_521;
  }
  const adler = new Uint8Array(4);
  new DataView(adler.buffer).setUint32(0, ((b << 16) | a) >>> 0);
  blocks.push(adler);
  const idat = new Uint8Array(blocks.reduce((n, p) => n + p.byteLength, 0));
  let at = 0;
  for (const p of blocks) {
    idat.set(p, at);
    at += p.byteLength;
  }
  const text = latin1(`Comment\0${SYNTHETIC_NOTICE}`);
  const parts = [
    Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    chunk("IHDR", ihdr),
    chunk("tEXt", text),
    chunk("IDAT", idat),
    chunk("IEND", new Uint8Array()),
  ];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
  at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.byteLength;
  }
  return out;
}

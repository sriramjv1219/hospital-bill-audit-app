/**
 * A minimal PDF writer for the synthetic bills: text pages in the standard Helvetica font
 * (each cell one text object, so a text-layer reader sees it at its position) and image-only
 * pages (a one-bit page image, as a scanner would make). No dates, IDs or compression, so the
 * output depends only on the input.
 */
import { type BitImage, packRows } from "./raster";

/** A4 in points. */
export const PAGE_WIDTH_PT = 595;
export const PAGE_HEIGHT_PT = 842;

/** One piece of text at (x, y) points from the top-left corner, or a filled box for text Helvetica cannot show. */
export interface PdfText {
  readonly x: number;
  readonly y: number;
  readonly text: string;
  readonly size: number;
}

/** A page of text, or a page that is one image covering the whole page. */
export type PdfPage =
  | { readonly kind: "text"; readonly items: readonly PdfText[] }
  | { readonly kind: "image"; readonly image: BitImage };

const encoder = new TextEncoder();

function isPrintableAscii(text: string): boolean {
  return /^[\x20-\x7e]*$/.test(text);
}

function escapePdfString(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

function textContent(items: readonly PdfText[]): string {
  const ops: string[] = [];
  for (const item of items) {
    const baseline = PAGE_HEIGHT_PT - item.y;
    if (isPrintableAscii(item.text)) {
      ops.push(
        `BT /F1 ${item.size} Tf ${item.x} ${baseline} Td (${escapePdfString(item.text)}) Tj ET`,
      );
    } else {
      // Text the standard font cannot show (for example Devanagari) is drawn as a box; its
      // reading is carried in the page's recording.
      const width = Math.round([...item.text].length * item.size * 0.5);
      ops.push(`${item.x} ${baseline} ${width} ${item.size} re f`);
    }
  }
  return `${ops.join("\n")}\n`;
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

/** Writes the pages as one PDF file. */
export function writePdf(pages: readonly PdfPage[]): Uint8Array {
  // Objects: 1 catalog, 2 pages, 3 font, then per page: page, content, [image].
  const objects: Uint8Array[] = [];
  const pageRefs: number[] = [];
  const add = (body: Uint8Array): number => {
    objects.push(body);
    return objects.length;
  };
  add(encoder.encode("<< /Type /Catalog /Pages 2 0 R >>"));
  add(new Uint8Array(0)); // the page tree, filled in below
  add(encoder.encode("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"));
  for (const page of pages) {
    let resources = "<< /Font << /F1 3 0 R >> >>";
    let content: Uint8Array;
    if (page.kind === "image") {
      const { image } = page;
      const data = concat(packRows(image));
      const imageRef = add(
        concat([
          encoder.encode(
            `<< /Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} ` +
              `/ColorSpace /DeviceGray /BitsPerComponent 1 /Length ${data.length} >>\nstream\n`,
          ),
          data,
          encoder.encode("\nendstream"),
        ]),
      );
      resources = `<< /XObject << /Im1 ${imageRef} 0 R >> >>`;
      content = encoder.encode(`q ${PAGE_WIDTH_PT} 0 0 ${PAGE_HEIGHT_PT} 0 0 cm /Im1 Do Q\n`);
    } else {
      content = encoder.encode(textContent(page.items));
    }
    const contentRef = add(
      concat([
        encoder.encode(`<< /Length ${content.length} >>\nstream\n`),
        content,
        encoder.encode("endstream"),
      ]),
    );
    const pageRef = add(
      encoder.encode(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH_PT} ${PAGE_HEIGHT_PT}] ` +
          `/Resources ${resources} /Contents ${contentRef} 0 R >>`,
      ),
    );
    pageRefs.push(pageRef);
  }
  objects[1] = encoder.encode(
    `<< /Type /Pages /Kids [${pageRefs.map((r) => `${r} 0 R`).join(" ")}] /Count ${pageRefs.length} >>`,
  );

  const parts: Uint8Array[] = [encoder.encode("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")];
  let offset = parts[0].length;
  const offsets: number[] = [];
  objects.forEach((body, index) => {
    offsets.push(offset);
    const part = concat([
      encoder.encode(`${index + 1} 0 obj\n`),
      body,
      encoder.encode("\nendobj\n"),
    ]);
    parts.push(part);
    offset += part.length;
  });
  const xref = [
    "xref",
    `0 ${objects.length + 1}`,
    "0000000000 65535 f ",
    ...offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n `),
    "trailer",
    `<< /Size ${objects.length + 1} /Root 1 0 R >>`,
    "startxref",
    String(offset),
    "%%EOF",
    "",
  ].join("\n");
  parts.push(encoder.encode(xref));
  return concat(parts);
}

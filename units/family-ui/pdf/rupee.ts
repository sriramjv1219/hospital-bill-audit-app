// The ₹ sign for the device PDF (family-ui code generation Step 40; the founder's PDF fonts decision
// of 2026-12-29). The built-in Helvetica fonts have no ₹, so it is a one-glyph `/Type3` font that
// our own path commands draw, in a regular and a bold weight. Its advance is the width of
// Helvetica's figures, so "₹1,20,000" sits as on screen, and its `/ToUnicode` map names U+20B9, so
// the sign copies and searches as ₹. No font file is involved.
import { HELVETICA_WIDTHS } from "./fontMetrics";
import { pdfDict } from "./pdfDict";

/** The ₹ sign. */
export const RUPEE = "\u20b9";

/** The one character code of the ₹ font. */
export const RUPEE_CODE = 1;

/**
 * The ₹ glyph's advance in 1/1000 em: the width of Helvetica's (tabular) figures, read from the
 * generated table so the two never drift apart.
 */
export const RUPEE_WIDTH: number = HELVETICA_WIDTHS["0".charCodeAt(0)]!;

/** The glyph's box in glyph space (1/1000 em), as the `d1` operator and `/FontBBox` give it. */
export const RUPEE_BOX = [20, -40, 540, 730] as const;

/** The stroke weight of each face, in glyph space. */
export const RUPEE_STROKE = { regular: 72, bold: 112 } as const;

/** A weight of the ₹ font. */
export type RupeeFace = keyof typeof RUPEE_STROKE;

/**
 * The glyph's drawing: the top bar, the bowl that falls from it and turns back to the left, the
 * second bar across the bowl, and the leg from the bowl's foot down to the right. Stroked with
 * round ends; `d1` makes it an uncoloured glyph drawn in the text colour.
 */
export function rupeeGlyph(face: RupeeFace): string {
  const [llx, lly, urx, ury] = RUPEE_BOX;
  return [
    `${RUPEE_WIDTH} 0 ${llx} ${lly} ${urx} ${ury} d1`,
    `${RUPEE_STROKE[face]} w 1 J 1 j`,
    "70 680 m 490 680 l S",
    "70 540 m 490 540 l S",
    "150 680 m 330 680 l 445 680 445 410 330 410 c 110 410 l S",
    "160 410 m 450 10 l S",
  ].join("\n");
}

/** A code as a CMap hex string in angle brackets (1 is hex 01, U+20B9 is hex 20B9). */
function cmapHex(code: number, digits: number): string {
  return `<${code.toString(16).toUpperCase().padStart(digits, "0")}>`;
}
const RUPEE_HEX = cmapHex(RUPEE_CODE, 2);
const RUPEE_UNICODE_HEX = cmapHex(RUPEE.codePointAt(0)!, 4);

/** The `/ToUnicode` map of the ₹ font: code 1 is U+20B9. */
export const RUPEE_TO_UNICODE = [
  "/CIDInit /ProcSet findresource begin",
  "12 dict begin",
  "begincmap",
  "/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def",
  "/CMapName /HBC-Rupee def",
  "/CMapType 2 def",
  "1 begincodespacerange",
  `${RUPEE_HEX} ${RUPEE_HEX}`,
  "endcodespacerange",
  "1 beginbfchar",
  `${RUPEE_HEX} ${RUPEE_UNICODE_HEX}`,
  "endbfchar",
  "endcmap",
  "CMapName currentdict /CMapResource defineresource pop",
  "end",
  "end",
].join("\n");

/** The `/Type3` font dictionary, given the object numbers of its glyph and its map. */
export function rupeeFontDict(glyphRef: number, toUnicodeRef: number): string {
  const [llx, lly, urx, ury] = RUPEE_BOX;
  return pdfDict(
    [
      "/Type /Font /Subtype /Type3",
      `/FontBBox [${llx} ${lly} ${urx} ${ury}]`,
      "/FontMatrix [0.001 0 0 0.001 0 0]",
      `/CharProcs ${pdfDict(`/rupee ${glyphRef} 0 R`)}`,
      `/Encoding ${pdfDict(`/Type /Encoding /Differences [${RUPEE_CODE} /rupee]`)}`,
      `/FirstChar ${RUPEE_CODE} /LastChar ${RUPEE_CODE} /Widths [${RUPEE_WIDTH}]`,
      "/Resources << >>",
      `/ToUnicode ${toUnicodeRef} 0 R`,
    ].join(" "),
  );
}

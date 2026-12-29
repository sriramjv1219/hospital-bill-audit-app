// One piece of PDF syntax shared by the writer and the fonts (family-ui code generation Step 40):
// a dictionary around entries that are already written.

/** A PDF dictionary around `body` (its entries, already written). */
export function pdfDict(body: string): string {
  return "<< " + body + " >>";
}

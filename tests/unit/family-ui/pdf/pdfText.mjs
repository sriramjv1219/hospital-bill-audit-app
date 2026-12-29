// Reads the PDFs named on the command line with the installed pdf.js (evaluation, XFA and font
// faces off; errors stop the read) and prints one JSON line: for each file, its page count and,
// per page, the text items in content order with their font's name. A test tool for the family-ui
// PDF tests (code generation Step 40), run in a child process on synthetic reports only, the way
// tests/renderer/document-intake/pdfText.mjs reads the renderer's parts.
import { readFileSync } from "node:fs";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

const out = [];
for (const file of process.argv.slice(2)) {
  const task = getDocument({
    data: new Uint8Array(readFileSync(file)),
    enableXfa: false,
    disableFontFace: true,
    useSystemFonts: false,
    isEvalSupported: false,
    stopAtErrors: true,
    verbosity: 0,
  });
  const doc = await task.promise;
  const pages = [];
  for (let p = 1; p <= doc.numPages; p += 1) {
    const content = await (await doc.getPage(p)).getTextContent();
    pages.push(
      content.items
        .filter((i) => typeof i.str === "string")
        .map((i) => ({
          str: i.str,
          eol: i.hasEOL === true,
          font: content.styles[i.fontName]?.fontFamily ?? "",
        })),
    );
  }
  out.push({ pages: doc.numPages, items: pages });
  await task.destroy();
}
process.stdout.write(`${JSON.stringify(out)}\n`);

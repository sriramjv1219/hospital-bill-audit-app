// Reads the text of every page of the PDFs named on the command line with pdf.js (evaluation, XFA
// and font faces off) and prints one JSON line: for each file, its page count and page texts. A test
// tool for the renderer tests (document-intake code-generation Step 16), run outside the sandbox on
// synthetic parts only.
import { readFileSync } from "node:fs";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";

const out = [];
for (const file of process.argv.slice(2)) {
  const task = getDocument({
    data: new Uint8Array(readFileSync(file)),
    enableXfa: false,
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: true,
    verbosity: 0,
  });
  const doc = await task.promise;
  const texts = [];
  for (let p = 1; p <= doc.numPages; p += 1) {
    const content = await (await doc.getPage(p)).getTextContent();
    texts.push(
      content.items
        .map((i) => i.str ?? "")
        .join(" ")
        .replace(/\s+/g, " ")
        .trim(),
    );
  }
  out.push({ pages: doc.numPages, texts });
  await task.destroy();
}
process.stdout.write(`${JSON.stringify(out)}\n`);

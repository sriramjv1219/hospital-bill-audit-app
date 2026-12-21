// Cleaning in both forms (document-intake code-generation Step 16; NFR7.9, NFR7.10;
// security-design section 7): the crafted PDFs with JavaScript, an attachment, a launch action, a
// URI link and XFA come out clean, every part's own qpdf dump holding none of the forbidden keys,
// or are refused. Damaged files and files in no accepted format are `damaged` with no part kept.
import {
  embeddedFilePdf,
  javascriptPdf,
  launchActionPdf,
  xfaPdf,
} from "@/scripts/test-set-quality/fixtures";
import {
  activeContentPdf,
  loadQpdf,
  textPdf,
  uriLinkPdf,
  zipFile,
} from "@/scripts/document-intake/make-fixtures";
import { forbiddenIn } from "@/renderer/src/intake/clean";
import { cut, describeForms, keysBesidesOriginal } from "./intakeHarness";

jest.setTimeout(300_000);

/** The forbidden keys each part's own JSON dump still holds. */
async function forbiddenInParts(parts: readonly Uint8Array[]): Promise<string[][]> {
  const q = await loadQpdf();
  return parts.map((part) => {
    q.FS.writeFile("/part.pdf", part);
    try {
      q.callMain(["/part.pdf", "--json-output=2", "--json-stream-data=none", "/part.json"]);
    } catch {
      // qpdf ends each command by throwing its exit status; the dump is read below.
    }
    return forbiddenIn(JSON.parse(Buffer.from(q.FS.readFile("/part.json")).toString("utf8")));
  });
}

describeForms("cleaning crafted PDFs", (form) => {
  const crafted = [
    ["JavaScript (open action)", javascriptPdf],
    ["an attachment", embeddedFilePdf],
    ["a launch action", launchActionPdf],
    ["XFA", xfaPdf],
    ["a URI link", uriLinkPdf],
    [
      "scripts, an attachment, page actions, a URI link and a launch link together",
      activeContentPdf,
    ],
  ] as const;
  for (const [name, make] of crafted) {
    it(`comes out clean or refused: ${name}`, async () => {
      const { answer, parts, store } = await cut(form.transport(), make());
      if (answer.outcome.kind === "ok") {
        expect(parts.length).toBeGreaterThan(0);
        expect(await forbiddenInParts(parts)).toEqual(parts.map(() => []));
      } else {
        expect(answer.outcome.kind).toBe("damaged");
        expect(keysBesidesOriginal(store)).toEqual([]);
      }
    });
  }

  it("refuses a truncated PDF as damaged and keeps no part", async () => {
    const whole = textPdf(3);
    const { answer, store } = await cut(form.transport(), whole.subarray(0, 200));
    expect(answer.outcome).toEqual({ kind: "damaged" });
    expect(keysBesidesOriginal(store)).toEqual([]);
  });

  it("refuses a renamed .docx and a ZIP as damaged", async () => {
    for (const file of [zipFile(), zipFile("synthetic.txt")]) {
      const { answer } = await cut(form.transport(), file);
      expect(answer.outcome).toEqual({ kind: "damaged" });
    }
  });
});

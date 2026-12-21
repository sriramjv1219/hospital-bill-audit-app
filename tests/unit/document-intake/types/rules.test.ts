// The document-type rules (BR6.1 to BR6.7; code-generation Step 28), as pure functions: the
// suggestion, the family's correction by scope, refinement from printed titles,
// not-a-hospital-document and one confirm-type per document. Scenarios S2, S3 and S18. Synthetic
// titles and names only.
import type { DocumentId, FileId } from "@/contracts/types/ids";
import type { DocumentType } from "@/contracts/types/shapes";
import type { IntakeFile } from "@/units/document-intake/model/records";
import { matchTitleWords, TITLE_WORDS } from "@/units/document-intake/model/titleWords";
import {
  correctionTargets,
  familyPatch,
  looksNotHospital,
  needsConfirmType,
  refineFromTitles,
  suggestionSiblings,
  suggestType,
  type TitledFile,
} from "@/units/document-intake/model/types";

const fid = (c: string) => `fil_${c.repeat(22)}` as FileId;
const DOC = `doc_${"D".repeat(22)}` as DocumentId;
const OTHER_DOC = `doc_${"E".repeat(22)}` as DocumentId;

type FileBits = Pick<
  IntakeFile,
  | "fileId"
  | "documentId"
  | "format"
  | "uploadState"
  | "typeSource"
  | "typeCorrectedByUser"
  | "documentType"
  | "notAHospitalDocument"
>;

function photo(c: string, more: Partial<FileBits> = {}): FileBits {
  return {
    fileId: fid(c),
    documentId: DOC,
    format: "jpeg",
    uploadState: "complete",
    typeSource: "none",
    typeCorrectedByUser: false,
    documentType: "unclassified-bill",
    notAHospitalDocument: false,
    ...more,
  };
}

const titled = (c: string, printedTitle?: string, more: Partial<TitledFile> = {}): TitledFile => ({
  fileId: fid(c),
  typeSource: "none",
  typeCorrectedByUser: false,
  ...(printedTitle ? { printedTitle } : {}),
  ...more,
});

describe("the title-word table, every row in order (BR6.7)", () => {
  const examples: Record<DocumentType, string[]> = {
    "discharge-summary": ["Discharge Summary"],
    "interim-bill": ["Interim Bill", "Running Bill", "Provisional Bill", "Interim Invoice"],
    "final-bill": ["Final Bill", "Discharge Bill", "Final Invoice", "Final Settlement"],
    "summary-bill": ["Summary Bill", "Bill Summary"],
    "pharmacy-bill": ["Pharmacy", "Chemist", "Medical Store", "Drug Bill"],
    "implant-invoice": ["Implant Invoice", "Implant Bill", "Stent Invoice"],
    "implant-sticker": ["Sticker"],
    "consumable-bill": ["Consumable"],
    estimate: ["Cost Estimate", "Estimate", "Quotation"],
    "package-letter": ["Package"],
    "payment-receipt": ["Receipt", "Advance", "Deposit"],
    "investigation-report": [
      "Laboratory",
      "Pathology",
      "Radiology",
      "Investigation",
      "Test Report",
    ],
    "unclassified-bill": [],
    "not-a-hospital-document": [],
  };

  it.each(TITLE_WORDS.map((row) => [row.type, row] as const))(
    "matches every phrase of the %s row, in any case",
    (type, row) => {
      expect(examples[type].map((e) => e.toLowerCase())).toEqual([...row.words]);
      for (const phrase of examples[type]) {
        expect(matchTitleWords(phrase.toUpperCase())).toBe(type);
        expect(matchTitleWords(`SYNTHETIC ${phrase} 12`)).toBe(type);
      }
    },
  );

  it("never gives unclassified-bill or not-a-hospital-document from words", () => {
    expect(TITLE_WORDS.map((r) => r.type)).not.toContain("unclassified-bill");
    expect(TITLE_WORDS.map((r) => r.type)).not.toContain("not-a-hospital-document");
  });

  it("keeps a Discharge Summary from ever becoming a final or summary bill", () => {
    expect(matchTitleWords("FINAL DISCHARGE SUMMARY")).toBe("discharge-summary");
    expect(matchTitleWords("Discharge Summary and Final Bill")).toBe("discharge-summary");
    expect(matchTitleWords("Bill Summary Discharge Summary")).toBe("discharge-summary");
  });

  it("takes an interim bill before a final bill, and a pharmacy before a receipt", () => {
    expect(matchTitleWords("Final bill (interim bill)")).toBe("interim-bill");
    expect(matchTitleWords("Pharmacy receipt")).toBe("pharmacy-bill");
  });

  it("matches nothing for a title in another script", () => {
    expect(matchTitleWords("अंतिम बिल")).toBeUndefined();
    expect(matchTitleWords("இறுதி பில்")).toBeUndefined();
  });
});

describe("the suggestion at completion (BR6.2)", () => {
  it("takes the PDF's page-1 words first, then the file name", () => {
    const pdf = { format: "pdf" as const, typeSource: "none" as const, typeCorrectedByUser: false };
    expect(suggestType(pdf, "FINAL BILL", "payment-receipt")).toEqual({
      documentType: "final-bill",
      typeSource: "pdf-words",
    });
    expect(suggestType(pdf, "SYNTHETIC PAGE", "payment-receipt")).toEqual({
      documentType: "payment-receipt",
      typeSource: "file-name",
    });
  });

  it("never reads words of a photo, and keeps IMG_0042 unclassified", () => {
    const jpeg = photo("A");
    expect(suggestType(jpeg, "FINAL BILL", undefined)).toBeUndefined();
    expect(suggestType(jpeg, "", "estimate")).toEqual({
      documentType: "estimate",
      typeSource: "file-name",
    });
  });

  it("gives no suggestion to a file the family typed", () => {
    const typed = photo("A", { typeSource: "family", typeCorrectedByUser: true });
    expect(suggestType({ ...typed, format: "pdf" }, "FINAL BILL", "estimate")).toBeUndefined();
  });

  it("applies a photo's suggestion to the untyped photos of its document only", () => {
    const files = [
      photo("A"),
      photo("B"),
      photo("C", { typeSource: "file-name" }),
      photo("D", { typeSource: "family", typeCorrectedByUser: true }),
      photo("E", { typeSource: "printed-title" }),
      photo("F", { uploadState: "removed" }),
      photo("G", { documentId: OTHER_DOC }),
    ];
    expect(suggestionSiblings(files[0], files)).toEqual([fid("B"), fid("C")]);
    expect(suggestionSiblings({ ...files[0], format: "pdf" }, files)).toEqual([]);
  });
});

describe("the family's correction by scope (BR6.4)", () => {
  const files = [
    photo("A"),
    photo("B"),
    photo("C", { uploadState: "refused" }),
    photo("D", { uploadState: "removed" }),
    photo("E", { documentId: OTHER_DOC }),
  ];

  it("applies to every photo of the document by default, never to removed or refused ones", () => {
    expect(correctionTargets(files[0], undefined, files)).toEqual({
      targets: [fid("A"), fid("B")],
    });
    expect(correctionTargets(files[1], "document", files)).toEqual({
      targets: [fid("A"), fid("B")],
    });
  });

  it("applies to one photo with scope file", () => {
    expect(correctionTargets(files[1], "file", files)).toEqual({ targets: [fid("B")] });
  });

  it("applies to a PDF alone, and refuses scope document on a PDF", () => {
    const pdf = photo("P", { format: "pdf", documentId: OTHER_DOC });
    expect(correctionTargets(pdf, undefined, [pdf, files[4]])).toEqual({ targets: [fid("P")] });
    const refused = correctionTargets(pdf, "document", [pdf]);
    expect(!("targets" in refused) && refused.error.code).toBe("VALIDATION_FAILED");
  });

  it("answers NOT_FOUND for a removed or refused file", () => {
    for (const gone of [files[2], files[3]]) {
      const answer = correctionTargets(gone, "file", files);
      expect(!("targets" in answer) && answer.error.code).toBe("NOT_FOUND");
    }
  });

  it("sets a file not yet placed in a document on its own", () => {
    const unplaced = photo("U", { documentId: undefined, format: undefined });
    expect(correctionTargets(unplaced, "document", files)).toEqual({ targets: [fid("U")] });
  });

  it("marks the choice as the family's and clears the not-a-hospital-document flag", () => {
    expect(familyPatch("final-bill")).toEqual({
      documentType: "final-bill",
      typeSource: "family",
      typeCorrectedByUser: true,
      notAHospitalDocument: false,
    });
  });
});

describe("refinement from printed titles (BR6.3)", () => {
  it("S2: eight photos where only the first is titled Interim Bill all become interim-bill", () => {
    const files = [
      titled("A", "CITY HOSPITAL INTERIM BILL"),
      ...["B", "C", "D", "E", "F", "G", "H"].map((c) => titled(c)),
    ];
    const changes = refineFromTitles("photos", files);
    expect(changes.size).toBe(8);
    for (const f of files) {
      expect(changes.get(f.fileId)).toEqual({
        documentType: "interim-bill",
        typeSource: "printed-title",
      });
    }
  });

  it("S3: a bill run then a titled receipt keeps the receipt apart", () => {
    const files = [titled("A", "Final Bill"), titled("B"), titled("C"), titled("D", "Receipt")];
    const changes = refineFromTitles("photos", files);
    expect(changes.get(fid("A"))?.documentType).toBe("final-bill");
    expect(changes.get(fid("B"))?.documentType).toBe("final-bill");
    expect(changes.get(fid("C"))?.documentType).toBe("final-bill");
    expect(changes.get(fid("D"))?.documentType).toBe("payment-receipt");
  });

  it("gives untitled photos before the first title the first title after them", () => {
    const files = [titled("A"), titled("B", "Pharmacy"), titled("C")];
    const changes = refineFromTitles("photos", files);
    expect(changes.get(fid("A"))?.documentType).toBe("pharmacy-bill");
    expect(changes.get(fid("C"))?.documentType).toBe("pharmacy-bill");
  });

  it("never overwrites a family type, even with a matching title", () => {
    const files = [
      titled("A", "Final Bill", { typeSource: "family", typeCorrectedByUser: true }),
      titled("B", undefined, { typeSource: "family", typeCorrectedByUser: true }),
      titled("C"),
    ];
    const changes = refineFromTitles("photos", files);
    expect(changes.has(fid("A"))).toBe(false);
    expect(changes.has(fid("B"))).toBe(false);
    expect(changes.get(fid("C"))?.documentType).toBe("final-bill");
  });

  it("changes nothing when no title matches, and does not spread titles in a PDF document", () => {
    expect(refineFromTitles("photos", [titled("A", "SYNTHETIC TEST BILL"), titled("B")]).size).toBe(
      0,
    );
    const pdf = refineFromTitles("pdf", [titled("A", "Estimate"), titled("B")]);
    expect([...pdf.keys()]).toEqual([fid("A")]);
  });
});

describe("not a hospital document (BR6.5) and confirm-type (BR6.6)", () => {
  it("S18: flags a photo of a street whose every page was read with no content", () => {
    expect(looksNotHospital(photo("A"), [{ readState: "read", contentFound: false }])).toBe(true);
  });

  it("does not flag a bill photo, an unread page, a family type or a file with no pages", () => {
    expect(looksNotHospital(photo("A"), [{ readState: "read", contentFound: true }])).toBe(false);
    expect(
      looksNotHospital(photo("A"), [
        { readState: "read", contentFound: false },
        { readState: "unreadable" },
      ]),
    ).toBe(false);
    expect(
      looksNotHospital(photo("A", { typeSource: "family", typeCorrectedByUser: true }), [
        { readState: "read", contentFound: false },
      ]),
    ).toBe(false);
    expect(looksNotHospital(photo("A"), [])).toBe(false);
  });

  it("asks once for a document with an unclassified file, and not once a type is known", () => {
    expect(needsConfirmType([photo("A"), photo("B")])).toBe(true);
    expect(needsConfirmType([photo("A", { documentType: "final-bill" })])).toBe(false);
  });

  it("does not ask for a flagged, removed or family-typed file", () => {
    expect(needsConfirmType([photo("A", { notAHospitalDocument: true })])).toBe(false);
    expect(needsConfirmType([photo("A", { uploadState: "removed" })])).toBe(false);
    expect(
      needsConfirmType([photo("A", { typeSource: "family", typeCorrectedByUser: true })]),
    ).toBe(false);
  });
});

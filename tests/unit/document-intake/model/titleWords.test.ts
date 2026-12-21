// The title-word table and its matches (BR6.2, BR6.7; code-generation Step 17). Synthetic names.
import {
  matchFileName,
  matchTitleWords,
  MAX_NAME_CHARS,
  TITLE_WORDS,
  wordsOf,
} from "@/units/document-intake/model/titleWords";

describe("the title-word table (BR6.7)", () => {
  it.each([
    ["FINAL BILL", "final-bill"],
    ["Discharge Summary of the patient", "discharge-summary"],
    ["Interim Bill no. 3", "interim-bill"],
    ["Running bill", "interim-bill"],
    ["Pharmacy", "pharmacy-bill"],
    ["Implant invoice", "implant-invoice"],
    ["Cost estimate", "estimate"],
    ["Receipt", "payment-receipt"],
    ["Radiology report", "investigation-report"],
  ])("matches %j as %s", (text, type) => {
    expect(matchTitleWords(text)).toBe(type);
  });

  it("takes the first row in table order when two rows match", () => {
    // "Discharge summary" comes before "final bill" and before "summary bill".
    expect(matchTitleWords("Final bill and discharge summary")).toBe("discharge-summary");
    expect(TITLE_WORDS[0].type).toBe("discharge-summary");
  });

  it("matches whole words only", () => {
    expect(matchTitleWords("Finalbill")).toBeUndefined();
    expect(matchTitleWords("prepackaged")).toBeUndefined();
  });

  it("answers no match for empty or letter-free text", () => {
    expect(matchTitleWords("")).toBeUndefined();
    expect(matchTitleWords("12345 ---")).toBeUndefined();
  });

  it("treats every non-letter as a break", () => {
    expect(wordsOf("Final_Bill-2026.pdf")).toBe("final bill pdf");
  });
});

describe("file-name matches (BR6.2)", () => {
  it.each([
    ["Final_Bill.pdf", "final-bill"],
    ["discharge-summary.PDF", "discharge-summary"],
    ["pharmacy bill 2.jpg", "pharmacy-bill"],
  ])("suggests %s from %j", (name, type) => {
    expect(matchFileName(name)).toBe(type);
  });

  it("keeps a camera name unclassified", () => {
    expect(matchFileName("IMG_0042.jpg")).toBeUndefined();
  });

  it("ignores the extension and anything past 255 characters", () => {
    expect(matchFileName("photo.receipt")).toBeUndefined();
    expect(matchFileName(`${"x".repeat(MAX_NAME_CHARS)} receipt.pdf`)).toBeUndefined();
  });

  it("matches a name that is only an extension-less title", () => {
    expect(matchFileName("receipt")).toBe("payment-receipt");
    expect(matchFileName(".receipt")).toBe("payment-receipt");
  });
});

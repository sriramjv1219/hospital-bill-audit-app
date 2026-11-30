// Step 4: Indian-script detection (BR1.4, TS-5), page fingerprints (BR1.6) and page checks (NFR7.4).
import type { PageReading } from "@/contracts/types/shapes";
import { pageFingerprint } from "@/units/bill-analysis/parse/fingerprint";
import { hasIndianScript, rowHasIndianScript } from "@/units/bill-analysis/parse/scripts";
import { checkPageBytes, MAX_PAGE_BYTES } from "@/units/bill-analysis/reading/pageChecks";

describe("Indian-script detection", () => {
  it.each([
    ["Devanagari", "कमरा शुल्क"],
    ["Tamil", "அறை"],
    ["Bengali", "কক্ষ"],
    ["Kannada", "ಕನ್ನಡ"],
    ["a Latin row with one Devanagari danda", "Room charges ।"],
  ])("finds %s", (_name, text) => {
    expect(hasIndianScript(text)).toBe(true);
  });

  it.each(["Room charges, general ward", "Paracetamol 500 mg", "₹ 1,50,000.00", "Café"])(
    "finds nothing in %p",
    (text) => {
      expect(hasIndianScript(text)).toBe(false);
    },
  );

  it("checks every cell of a row", () => {
    expect(rowHasIndianScript(["RM001", "कमरा", "1,200.00"])).toBe(true);
    expect(rowHasIndianScript(["RM001", "Room", "1,200.00"])).toBe(false);
  });
});

const position = { page: 1, box: { x: 0, y: 0, w: 0.1, h: 0.1 } };
function reading(net: string, confidence = 0.9): PageReading {
  return {
    readerName: "recorded-output",
    readerVersion: "1",
    pageNumber: 1,
    legibility: 0.9,
    headerFields: [{ field: "billNumber", text: "SYN-1", confidence, position }],
    lineItems: [{ cells: [{ field: "net", text: net, confidence, position }], position }],
    totals: [],
    dischargeSummaryFields: [],
    unreadLines: [],
  };
}

describe("page fingerprints", () => {
  it("is stable across runs and 64 hex characters", () => {
    expect(pageFingerprint(reading("10.00"))).toBe(pageFingerprint(reading("10.00")));
    expect(pageFingerprint(reading("10.00"))).toMatch(/^[0-9a-f]{64}$/);
  });

  it("changes when one value changes", () => {
    expect(pageFingerprint(reading("10.00"))).not.toBe(pageFingerprint(reading("10.01")));
  });

  it("ignores confidence and position, so a re-read copy matches", () => {
    expect(pageFingerprint(reading("10.00", 0.5))).toBe(pageFingerprint(reading("10.00", 0.99)));
  });
});

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
function withPrefix(prefix: readonly number[], size = 64): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set(prefix);
  return bytes;
}
const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "OK" : r.error!.code);

describe("page checks (NFR7.4)", () => {
  it("accepts a PDF at exactly 25,000,000 bytes and refuses one more", () => {
    const pdfHead = [...new TextEncoder().encode("%PDF-1.4")];
    expect(checkPageBytes(withPrefix(pdfHead, MAX_PAGE_BYTES))).toEqual({ ok: true, value: "pdf" });
    expect(code(checkPageBytes(withPrefix(pdfHead, MAX_PAGE_BYTES + 1)))).toBe("VALIDATION_FAILED");
  });

  it("accepts a PNG, a JPEG, a WebP and a TIFF as images", () => {
    const webp = [...new TextEncoder().encode("RIFF\0\0\0\0WEBP")];
    for (const prefix of [PNG, [0xff, 0xd8, 0xff, 0xe0], webp, [0x49, 0x49, 0x2a, 0x00]]) {
      expect(checkPageBytes(withPrefix(prefix))).toEqual({ ok: true, value: "image" });
    }
  });

  it("refuses a renamed text file, a RIFF that is not WebP, and an empty page", () => {
    expect(code(checkPageBytes(new TextEncoder().encode("Total payable 100.00")))).toBe(
      "VALIDATION_FAILED",
    );
    expect(
      code(checkPageBytes(withPrefix([...new TextEncoder().encode("RIFF\0\0\0\0WAVE")]))),
    ).toBe("VALIDATION_FAILED");
    expect(code(checkPageBytes(new Uint8Array(0)))).toBe("VALIDATION_FAILED");
  });
});

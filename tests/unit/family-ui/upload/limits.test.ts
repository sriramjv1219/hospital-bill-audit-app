// family-ui code generation Step 24 (BR4.2; W5 step 3): the limits the browser can see.
import { TEXT } from "@/text/catalogue";
import {
  MAX_FILE_BYTES,
  MAX_FILES,
  MAX_PAGES,
  checkLimits,
  refusalTextKey,
} from "@/units/family-ui/upload/limits";

describe("checkLimits", () => {
  it("accepts files within every limit (happy path)", () => {
    expect(checkLimits([{ size: 10 }, { size: MAX_FILE_BYTES, pages: 1 }], 0, true)).toEqual([
      { ok: true },
      { ok: true },
    ]);
  });

  it("refuses a file over 25,000,000 bytes and one with more than 60 known pages", () => {
    expect(checkLimits([{ size: MAX_FILE_BYTES + 1 }], 0, true)).toEqual([
      { ok: false, code: "LIMIT_FILE_SIZE" },
    ]);
    expect(checkLimits([{ size: 1, pages: MAX_PAGES + 1 }], 0, true)).toEqual([
      { ok: false, code: "LIMIT_PAGES" },
    ]);
    expect(checkLimits([{ size: 1, pages: MAX_PAGES }], 0, true)).toEqual([{ ok: true }]);
  });

  it("refuses the 21st counted file, counting earlier files of the same choice", () => {
    const verdicts = checkLimits([{ size: 1 }, { size: 1 }], MAX_FILES - 1, true);
    expect(verdicts).toEqual([{ ok: true }, { ok: false, code: "LIMIT_FILES" }]);
  });

  it("leaves the file count to the server after a reload", () => {
    expect(checkLimits([{ size: 1 }], MAX_FILES + 3, false)).toEqual([{ ok: true }]);
  });

  it("does not count a replacement page", () => {
    expect(checkLimits([{ size: 1, pages: 1 }], MAX_FILES, true, true)).toEqual([{ ok: true }]);
  });
});

describe("refusalTextKey", () => {
  it.each([
    ["LIMIT_FILES", "family.upload.error.limit-files"],
    ["LIMIT_FILE_SIZE", "family.upload.error.limit-file-size"],
    ["LIMIT_PAGES", "family.upload.error.limit-pages"],
    ["UNSUPPORTED_FORMAT", "family.upload.error.unsupported-format"],
    ["FILE_DAMAGED", "family.upload.error.file-damaged"],
    ["ALREADY_UPLOADED", "family.upload.error.already-uploaded"],
  ])("names %s with %s", (code, key) => {
    expect(refusalTextKey(code)).toBe(key);
    expect(TEXT[refusalTextKey(code)]).toBeTruthy();
  });

  it("falls back to the shared error text for any other code", () => {
    expect(refusalTextKey("CHECKSUM_MISMATCH")).toMatch(/^error\./);
    expect(refusalTextKey("SOMETHING_NEW")).toMatch(/^error\./);
  });
});

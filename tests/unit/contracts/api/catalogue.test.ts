// The text catalogue (NFR13.1, BR1.6): every browser-facing code has text, and screens
// never fall back to a server reason.
import { ERROR_CODES, ERROR_REGISTRY, messageKeyFor } from "@/contracts/server/errors/registry";
import { catalogueMessage } from "@/contracts/server/routes/errorResponse";
import { errorKey, errorText, hasText, t, TEXT } from "@/text/catalogue";

describe("text catalogue", () => {
  it("has text for every registry code that has a browser code", () => {
    const browserFacing = ERROR_CODES.filter((code) => "browserCode" in ERROR_REGISTRY[code]);
    expect(browserFacing.length).toBeGreaterThanOrEqual(25);
    for (const code of browserFacing) {
      expect(hasText(messageKeyFor(code))).toBe(true);
    }
  });

  it("has text for every browser code itself, so screens can choose text by code", () => {
    const browserCodes = new Set(
      ERROR_CODES.map((code) => (ERROR_REGISTRY[code] as { browserCode?: string }).browserCode),
    );
    browserCodes.delete(undefined);
    for (const code of browserCodes) expect(hasText(errorKey(String(code)))).toBe(true);
  });

  it("uses the same message key pattern as the registry", () => {
    for (const code of ERROR_CODES) expect(errorKey(code)).toBe(messageKeyFor(code));
  });

  it("falls back to the INTERNAL text for an unknown code", () => {
    expect(errorText("SOMETHING_NEW")).toBe(TEXT["error.internal"]);
    expect(catalogueMessage("READ_FAILED")).toBe(TEXT["error.internal"]);
    expect(errorText("LIMIT_FILE_SIZE")).toMatch(/25 MB/);
  });

  it("has non-empty text for every key and no text that tells people to withhold payment", () => {
    for (const value of Object.values(TEXT)) {
      expect(value.trim().length).toBeGreaterThan(0);
      expect(value).not.toMatch(/don't pay|do not pay|withhold|refuse to pay/i);
    }
    expect(t("report.still-checking")).toMatch(/^Still checking/);
  });
});

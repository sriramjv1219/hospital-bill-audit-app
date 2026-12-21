// Step 6: the malformed-input matrix for primitives (NFR7.1; BR2.1 to BR2.3, BR2.6, BR3.1).
import { parseInput } from "@/contracts/server/schemas/parse";
import {
  calendarDate,
  ids,
  instant,
  paise,
  quantity,
  sha256Hex,
} from "@/contracts/server/schemas/primitives";
import { ID_KIND_NAMES, ID_KINDS } from "@/contracts/server/ids/kinds";
import { PAISE_BOUND, signOf } from "@/contracts/server/money/policy";
import { fakeId } from "../harness/builders";

function code(schema: Parameters<typeof parseInput>[0], value: unknown) {
  const result = parseInput(schema, value);
  return result.ok ? "OK" : result.error.code;
}

describe("typed IDs (BR3.1)", () => {
  it.each(ID_KIND_NAMES.filter((k) => ID_KINDS[k].formation === "random"))(
    "%s accepts its prefix plus 22 URL-safe characters",
    (kind) => {
      expect(code(ids[kind], fakeId(ID_KINDS[kind].prefix, "aZ09_-"))).toBe("OK");
    },
  );

  it("refuses a wrong prefix, a wrong length, a bad character and a non-string", () => {
    expect(code(ids.LineId, fakeId("fnd_"))).toBe("VALIDATION_FAILED");
    expect(code(ids.LineId, `lin_${"A".repeat(21)}`)).toBe("VALIDATION_FAILED");
    expect(code(ids.LineId, `lin_${"A".repeat(23)}`)).toBe("VALIDATION_FAILED");
    expect(code(ids.LineId, `lin_${"A".repeat(21)}=`)).toBe("VALIDATION_FAILED");
    expect(code(ids.LineId, 12345)).toBe("VALIDATION_FAILED");
  });

  it("accepts a named CheckId and refuses an unnamed or upper-case one", () => {
    expect(code(ids.CheckId, "chk_duplicate-charges")).toBe("OK");
    expect(code(ids.CheckId, "chk_")).toBe("VALIDATION_FAILED");
    expect(code(ids.CheckId, "chk_Duplicate")).toBe("VALIDATION_FAILED");
    expect(code(ids.CheckId, `chk_${"a".repeat(61)}`)).toBe("VALIDATION_FAILED");
  });

  it("has 26 kinds with distinct prefixes (test-set-quality CN-47 added three, document-intake CN-DI3 two)", () => {
    const prefixes = ID_KIND_NAMES.map((k) => ID_KINDS[k].prefix);
    expect(ID_KIND_NAMES).toHaveLength(26);
    expect(new Set(prefixes).size).toBe(26);
  });
});

describe("Paise (BR2.1 to BR2.3)", () => {
  const nonNegative = paise("BillLine.grossAmount");
  const signed = paise("BillLine.netAmount");

  it("accepts whole paise at the bound and refuses one past it", () => {
    expect(code(nonNegative, PAISE_BOUND)).toBe("OK");
    expect(code(nonNegative, PAISE_BOUND + 1)).toBe("VALIDATION_FAILED");
    expect(code(signed, -PAISE_BOUND)).toBe("OK");
    expect(code(signed, -PAISE_BOUND - 1)).toBe("VALIDATION_FAILED");
  });

  it("refuses a negative value in a non-negative field and keeps it in a signed one (BR2.2, BR2.4)", () => {
    expect(code(nonNegative, -1)).toBe("VALIDATION_FAILED");
    expect(code(signed, -45_000)).toBe("OK");
  });

  it("refuses a fraction of a paisa, a string and a formatted amount (BR2.1)", () => {
    expect(code(nonNegative, 10.5)).toBe("VALIDATION_FAILED");
    expect(code(nonNegative, "1000")).toBe("VALIDATION_FAILED");
    expect(code(nonNegative, "₹1,000.00")).toBe("VALIDATION_FAILED");
  });

  it("treats an unlisted money field as non-negative", () => {
    expect(signOf("SomethingNew.amount")).toBe("non-negative");
    expect(code(paise("SomethingNew.amount"), -5)).toBe("VALIDATION_FAILED");
  });
});

describe("dates and instants (BR2.6)", () => {
  it("accepts an ISO calendar date and refuses other forms", () => {
    expect(code(calendarDate, "2026-11-15")).toBe("OK");
    expect(code(calendarDate, "15-11-2026")).toBe("VALIDATION_FAILED");
    expect(code(calendarDate, "2026-02-30")).toBe("VALIDATION_FAILED");
    expect(code(calendarDate, "2026-11-15T00:00:00Z")).toBe("VALIDATION_FAILED");
  });

  it("accepts a UTC instant and refuses an offset, a local time and missing seconds", () => {
    expect(code(instant, "2026-11-15T10:00:00Z")).toBe("OK");
    expect(code(instant, "2026-11-15T10:00:00.250Z")).toBe("OK");
    expect(code(instant, "2026-11-15T15:30:00+05:30")).toBe("VALIDATION_FAILED");
    expect(code(instant, "2026-11-15T10:00:00")).toBe("VALIDATION_FAILED");
    expect(code(instant, "2026-11-15T10:00Z")).toBe("VALIDATION_FAILED");
  });
});

describe("quantity and digests", () => {
  it("accepts up to 3 decimal places, refuses more and refuses negatives", () => {
    expect(code(quantity, 0.5)).toBe("OK");
    expect(code(quantity, 1.125)).toBe("OK");
    expect(code(quantity, 1.1255)).toBe("VALIDATION_FAILED");
    expect(code(quantity, -1)).toBe("VALIDATION_FAILED");
    expect(code(quantity, "2")).toBe("VALIDATION_FAILED");
  });

  it("accepts a lower-case SHA-256 hex digest only", () => {
    expect(code(sha256Hex, "a".repeat(64))).toBe("OK");
    expect(code(sha256Hex, "A".repeat(64))).toBe("VALIDATION_FAILED");
    expect(code(sha256Hex, "a".repeat(63))).toBe("VALIDATION_FAILED");
  });
});

describe("parseInput (NFR7.5)", () => {
  it("returns a fixed reason that names no value", () => {
    const result = parseInput(ids.SessionId, "ses_secret-value-that-must-not-leak");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.reason).toBe("input did not match its schema");
      expect(result.error.reason).not.toContain("secret");
    }
  });
});

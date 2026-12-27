// Step 6: the error code registry and the Result helpers (BR1.1 to BR1.7, NFR13.1).
import {
  ERROR_CODES,
  ERROR_REGISTRY,
  definitionFor,
  httpStatusFor,
  isErrorCode,
  messageKeyFor,
} from "@/contracts/server/errors/registry";
import {
  MAX_REASON_LENGTH,
  fail,
  internal,
  isOk,
  notImplemented,
  ok,
  okVoid,
} from "@/contracts/server/errors/result";

describe("error code registry", () => {
  it("holds exactly 56 unique codes in upper snake case (CN-15 added RATE_LIMITED; test-set-quality twelve; document-intake seven; internal-ui two; session-privacy one)", () => {
    expect(ERROR_CODES).toHaveLength(56);
    expect(new Set(ERROR_CODES).size).toBe(56);
    for (const code of ERROR_CODES) expect(code).toMatch(/^[A-Z]+(_[A-Z]+)*$/);
  });

  it("gives every browser-facing code a status and a message key of the right pattern (BR1.6)", () => {
    for (const code of ERROR_CODES) {
      const def = ERROR_REGISTRY[code];
      if ("browserCode" in def) {
        expect(httpStatusFor(def)).toEqual(expect.any(Number));
        expect(messageKeyFor(code)).toMatch(/^error\.[a-z]+(-[a-z]+)*$/);
      }
    }
    expect(messageKeyFor("LIMIT_FILE_SIZE")).toBe("error.limit-file-size");
  });

  it("gives the label-draft codes 409 and 413, each with its own browser code (CN-IU3)", () => {
    expect(ERROR_REGISTRY.DRAFT_STALE).toMatchObject({ browserCode: "DRAFT_STALE" });
    expect(httpStatusFor(ERROR_REGISTRY.DRAFT_STALE)).toBe(409);
    expect(ERROR_REGISTRY.DRAFT_TOO_LARGE).toMatchObject({ browserCode: "DRAFT_TOO_LARGE" });
    expect(httpStatusFor(ERROR_REGISTRY.DRAFT_TOO_LARGE)).toBe(413);
    expect(messageKeyFor("DRAFT_STALE")).toBe("error.draft-stale");
    expect(messageKeyFor("DRAFT_TOO_LARGE")).toBe("error.draft-too-large");
    expect(isErrorCode("DRAFT_STALE")).toBe(true);
  });

  it("gives LIMIT_PAGES 409 at announce and 422 at completion", () => {
    const def = ERROR_REGISTRY.LIMIT_PAGES;
    expect(httpStatusFor(def, "announce")).toBe(409);
    expect(httpStatusFor(def, "complete")).toBe(422);
    expect(httpStatusFor(def)).toBe(409);
  });

  it("gives codes that never reach a browser a handling entry and no status (BR1.7)", () => {
    for (const code of [
      "READ_FAILED",
      "READ_TIMEOUT",
      "READ_REJECTED",
      "SERVICE_UNAVAILABLE",
      "CANCELLED",
      "STORE_FAILED",
    ] as const) {
      const def = ERROR_REGISTRY[code];
      expect("browserCode" in def).toBe(false);
      expect(def.handling).toEqual(expect.any(String));
      expect(httpStatusFor(def)).toBeUndefined();
    }
  });

  it("maps NOT_IMPLEMENTED to INTERNAL 500 and DECLARATION_INCOMPLETE to VALIDATION_FAILED", () => {
    expect(ERROR_REGISTRY.NOT_IMPLEMENTED.browserCode).toBe("INTERNAL");
    expect(httpStatusFor(ERROR_REGISTRY.NOT_IMPLEMENTED)).toBe(500);
    expect(ERROR_REGISTRY.DECLARATION_INCOMPLETE.browserCode).toBe("VALIDATION_FAILED");
    expect(ERROR_REGISTRY.PROMOTION_REQUIRED.browserCode).toBe("PROMOTION_GATE_FAILED");
  });

  it("treats a code it does not know as INTERNAL (BR1.3)", () => {
    expect(isErrorCode("SOMETHING_NEW")).toBe(false);
    expect(definitionFor("SOMETHING_NEW").code).toBe("INTERNAL");
    expect(definitionFor(42).code).toBe("INTERNAL");
    expect(definitionFor("NOT_FOUND").code).toBe("NOT_FOUND");
  });
});

describe("Result helpers (BR1.1, BR1.4)", () => {
  it("builds Success with and without a value", () => {
    expect(ok(5)).toEqual({ ok: true, value: 5 });
    expect(okVoid()).toEqual({ ok: true, value: undefined });
    expect(isOk(ok(1))).toBe(true);
    expect(isOk(fail("NOT_FOUND", "x"))).toBe(false);
  });

  it("never produces a reason over 200 characters", () => {
    const failure = fail("INTERNAL", "x".repeat(500));
    expect(failure.error.reason).toHaveLength(MAX_REASON_LENGTH);
    expect(MAX_REASON_LENGTH).toBe(200);
  });

  it("never produces an empty reason", () => {
    expect(fail("INTERNAL", "   ").error.reason).toBe("failed");
  });

  it("keeps limit only for LIMIT_* codes (NFR7.5)", () => {
    expect(fail("LIMIT_FILES", "too many files", 20).error).toEqual({
      code: "LIMIT_FILES",
      reason: "too many files",
      limit: 20,
    });
    expect(fail("NOT_FOUND", "missing", 20).error).toEqual({
      code: "NOT_FOUND",
      reason: "missing",
    });
  });

  it("builds the INTERNAL and NOT_IMPLEMENTED failures", () => {
    expect(internal().error).toEqual({ code: "INTERNAL", reason: "unexpected fault" });
    expect(notImplemented().error).toEqual({ code: "NOT_IMPLEMENTED", reason: "stand-in" });
  });
});

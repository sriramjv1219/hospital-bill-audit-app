// family-ui code generation Step 13 (NFR7.7; BR9.1): the code-only error type and the code-to-
// catalogue map. The catalogue is never mocked.
import { ERROR_CODES, ERROR_REGISTRY } from "@/contracts/server/errors/registry";
import {
  errorCodeOf,
  errorTextKey,
  FamilyError,
  isFamilyError,
  LOCAL_ERROR_CODES,
} from "@/units/family-ui/api/errors";
import { hasText, t } from "@/text/catalogue";

describe("FamilyError", () => {
  it("carries the code only, as its message, with the status when there is one", () => {
    const error = new FamilyError("NOT_FOUND", 404);
    expect(error).toMatchObject({ name: "FamilyError", code: "NOT_FOUND", status: 404 });
    expect(error.message).toBe("NOT_FOUND");
    expect(Object.keys(error).sort()).toEqual(["code", "name", "status"]);
    expect(new FamilyError("NETWORK").status).toBeUndefined();
  });

  it("is told apart from other thrown values", () => {
    expect(isFamilyError(new FamilyError("GUARD"))).toBe(true);
    expect(isFamilyError(new Error("GUARD"))).toBe(false);
    expect(isFamilyError({ code: "GUARD" })).toBe(false);
  });
});

describe("errorTextKey", () => {
  it.each(LOCAL_ERROR_CODES.map((c) => [c]))("gives %s the generic 'work is kept' text", (code) => {
    expect(errorTextKey(code)).toBe("family.common.something-wrong");
  });

  it("gives every browser-facing C1 code its own catalogue text", () => {
    const browserCodes = ERROR_CODES.filter((c) => "browserCode" in ERROR_REGISTRY[c]);
    for (const code of browserCodes) {
      const key = errorTextKey(code);
      expect(hasText(key)).toBe(true);
      expect(key).toBe(`error.${code.toLowerCase().replace(/_/g, "-")}`);
    }
    expect(t(errorTextKey("JOB_RUNNING"))).toMatch(/still being checked/);
  });

  it("gives an unknown code the INTERNAL text", () => {
    expect(errorTextKey("SOMETHING_NEW")).toBe("error.internal");
    expect(errorTextKey("")).toBe("error.internal");
  });
});

describe("errorCodeOf", () => {
  it("reads the code of a C1 error body", () => {
    expect(errorCodeOf({ code: "NOT_FOUND", message: "x" })).toBe("NOT_FOUND");
  });

  it.each([[undefined], [null], ["NOT_FOUND"], [[]], [{}], [{ code: 404 }], [{ code: "lower" }]])(
    "answers undefined for %p",
    (body) => {
      expect(errorCodeOf(body)).toBeUndefined();
    },
  );
});

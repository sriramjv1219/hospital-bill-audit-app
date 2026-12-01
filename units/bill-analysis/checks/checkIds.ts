import "server-only";

/**
 * The 33 check IDs of bill-analysis (functional-spec.md section 10; Functional Design Q8 A):
 * 18 launch checks, 8 document checks given as guidance and 7 shadow checks. The definitions
 * with their waves, classes and inputs are built with the checks (plan Step 22); this list is
 * what the logger's value check accepts for `checkId` (security-design.md section 6).
 */
export const CHECK_CODES = [
  "CAL-01",
  "CAL-02",
  "CAL-03",
  "CAL-04",
  "CAL-06",
  "CAL-07",
  "DUP-01",
  "DUP-03",
  "DUP-04",
  "DUP-05",
  "DUP-06",
  "DUP-07",
  "LOS-01",
  "LOS-03",
  "RM-02",
  "RX-01",
  "RX-02",
  "RX-03",
  "CON-03",
  "CON-04",
  "IMP-02",
  "PKG-01",
  "PKG-02",
  "PKG-03",
  "DOC-01",
  "DOC-02",
  "DOC-03",
  "DOC-04",
  "DOC-05",
  "DOC-06",
  "DOC-07",
  "DOC-08",
  "CLN-01",
] as const;

/** A check code such as `CAL-01`. */
export type CheckCode = (typeof CHECK_CODES)[number];

/** The `CheckId` form of a code: `chk_` and the code in lower case, such as `chk_cal-01`. */
export function checkIdOf(code: CheckCode): string {
  return `chk_${code.toLowerCase()}`;
}

/** Every check ID, in code order. */
export const CHECK_IDS: readonly string[] = CHECK_CODES.map(checkIdOf);

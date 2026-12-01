/**
 * Canary strings for the log-scan tests (bill-analysis NFR8.1; unit-test-instructions.md "Test
 * data management"). Each is made up, distinctive and planted in a synthetic page; a test fails
 * if any of them ever appears in a log line, a metric event or a failure reason.
 */
export const CANARIES = {
  patientName: "Canary Patient Zeta",
  uhid: "CANARY-UHID-7791",
  phone: "+91 90000 77791",
  address: "77 Canary Lane Testpur",
  policyNumber: "CANARY-POL-7791",
  age: "61 canary-age",
  lineDescription: "Canary line item omega",
} as const;

/** Every canary value, for scanning. */
export const CANARY_VALUES: readonly string[] = Object.values(CANARIES);

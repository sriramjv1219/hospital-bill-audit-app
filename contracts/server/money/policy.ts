import "server-only";

/** Whether a money field may be negative (entities.md, MoneyFieldPolicy; BR2.2). */
export type MoneySign = "signed" | "non-negative";

/**
 * The money field policy: 19 fields with their sign (`BillTotals.roundOff` added by change
 * note CN-11; `CheckResult.billed` and `CheckResult.expected` by CN-12). A field not listed is
 * non-negative until a change note lists it as signed.
 */
export const MONEY_FIELD_POLICY = {
  "BillLine.unitRate": "non-negative",
  "BillLine.grossAmount": "non-negative",
  "BillLine.discount": "non-negative", // stored positive and subtracted (BR2.4)
  "BillLine.tax": "non-negative",
  "BillLine.netAmount": "signed", // reversal and credit lines (BR2.4)
  "BillTotals.sectionSubtotals": "signed",
  "BillTotals.grossTotal": "signed",
  "BillTotals.discounts": "non-negative",
  "BillTotals.taxes": "non-negative",
  "BillTotals.advances": "non-negative",
  "BillTotals.insurerApproved": "non-negative",
  "BillTotals.patientPayable": "signed", // a refund due is negative
  "BillTotals.amountPaid": "non-negative",
  "BillTotals.roundOff": "signed", // a round-off adjusts up or down (CN-11)
  "CheckResult.billed": "signed", // a printed balance due may be a refund (CN-12)
  "CheckResult.expected": "signed", // an expected balance may be a refund (CN-12)
  "Finding.affectedAmount": "non-negative",
  "PackageTerms.packagePrice": "non-negative",
  "LabellingSettings.complexValueThreshold": "non-negative",
} as const satisfies Record<string, MoneySign>;

/** A money field named as `Shape.field`. */
export type MoneyField = keyof typeof MONEY_FIELD_POLICY | `${string}.${string}`;

/** The sign policy of a money field; unlisted fields are non-negative (BR2.2). */
export function signOf(field: MoneyField): MoneySign {
  const policy = MONEY_FIELD_POLICY as Record<string, MoneySign>;
  return Object.hasOwn(policy, field) ? policy[field] : "non-negative";
}

/** The magnitude bound on any Paise value: Rs 100 crore (BR2.3). */
export const PAISE_BOUND = 100_000_000_000;

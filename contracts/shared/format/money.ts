// Browser-safe money formatting (internal-ui NFR Design R-16). Moved from
// `units/findings-report/format/money.ts`, which re-exports both names with no change in
// behaviour; the internal pages' `Money` part uses the same functions.

/**
 * Writes money in whole paise as Indian rupees (TS-5; NFR13.1): the ₹ sign, lakh and crore
 * grouping (1,00,000 and 1,00,00,000), and paise only when not zero. No `Intl`, so the output is
 * the same on every server and in every locale. A negative amount is a credit (BR12.9).
 */
export function formatRupees(paise: number | bigint): string {
  const value = typeof paise === "bigint" ? paise : BigInt(Math.trunc(paise));
  if (typeof paise === "number" && !Number.isInteger(paise)) {
    throw new RangeError("money must be whole paise");
  }
  const negative = value < BigInt(0);
  const magnitude = negative ? -value : value;
  const rupees = magnitude / BigInt(100);
  const rest = magnitude % BigInt(100);
  const grouped = groupIndian(rupees.toString());
  const fraction = rest === BigInt(0) ? "" : `.${rest.toString().padStart(2, "0")}`;
  // A credit is written "−₹500 (credit)" with a true minus sign (BR12.9).
  return negative ? `−₹${grouped}${fraction} (credit)` : `₹${grouped}${fraction}`;
}

/** Groups digits the Indian way: the last three, then pairs (12,34,56,789). */
export function groupIndian(digits: string): string {
  if (digits.length <= 3) return digits;
  const last = digits.slice(-3);
  let head = digits.slice(0, -3);
  const pairs: string[] = [];
  while (head.length > 2) {
    pairs.unshift(head.slice(-2));
    head = head.slice(0, -2);
  }
  if (head.length > 0) pairs.unshift(head);
  return `${pairs.join(",")},${last}`;
}

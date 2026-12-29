// Money typed by the family and money shown by GET /lines (NFR7.11; BR6.3; FD R-16; security
// design section 12; frontend-components section 5). Money is whole paise end to end: both
// conversions are exact integer arithmetic on the digits, with no floating point, and nothing
// else converts money. The result is an integer decimal string, as C1 `LineCorrection` takes it.

/** The largest amount the family may type: ₹99,99,99,999.99 (in whole rupees). */
export const MAX_RUPEES = 999_999_999;

/** The fields whose value is money (C1 `LineCorrection`; CN-FU6, CN-FU8). */
export const MONEY_FIELDS = [
  "unitRate",
  "grossAmount",
  "discount",
  "tax",
  "netAmount",
  "mrp",
] as const;
/** A money field. */
export type MoneyField = (typeof MONEY_FIELDS)[number];

/** True for a money field. */
export function isMoneyField(field: string): field is MoneyField {
  return (MONEY_FIELDS as readonly string[]).includes(field);
}

/** True for the one signed field: only the net amount may be negative (a credit, FD R-16). */
export function isSignedField(field: string): boolean {
  return field === "netAmount";
}

const PLAIN = /^\d+$/;
const WESTERN = /^\d{1,3}(,\d{3})+$/;
const INDIAN = /^\d{1,2}(,\d{2})*,\d{3}$/;

/** Whole rupees and paise digits joined into a paise string, without leading zeros. */
function paiseOf(negative: boolean, rupees: string, fraction: string): string {
  const digits = `${rupees}${fraction.padEnd(2, "0")}`.replace(/^0+(?=\d)/, "");
  return negative && digits !== "0" ? `-${digits}` : digits;
}

/**
 * The paise string for an amount the family typed: digits with Indian or Western grouping, up to
 * two decimals, up to ₹99,99,99,999.99, an optional ₹ sign, and a leading hyphen or U+2212 only
 * when `signed` (the net amount). Anything else ("28k", "", "-5" unsigned, "1.250") is undefined
 * and nothing is sent.
 */
export function parseAmount(
  text: string,
  options: { readonly signed: boolean },
): string | undefined {
  let rest = text.trim();
  let negative = false;
  if (rest.startsWith("-") || rest.startsWith("\u2212")) {
    if (!options.signed) return undefined;
    negative = true;
    rest = rest.slice(1).trimStart();
  }
  if (rest.startsWith("₹")) rest = rest.slice(1).trimStart();
  const [whole, fraction = "", extra] = rest.split(".");
  if (extra !== undefined || whole === undefined || whole === "") return undefined;
  if (!/^\d{0,2}$/.test(fraction) || (rest.includes(".") && fraction === "")) return undefined;
  if (!(PLAIN.test(whole) || WESTERN.test(whole) || INDIAN.test(whole))) return undefined;
  const rupees = whole.replace(/,/g, "");
  if (Number(rupees) > MAX_RUPEES) return undefined;
  return paiseOf(negative, rupees, fraction);
}

/**
 * The paise string of a value `GET /lines` shows (rupees with two decimals, "1840.00"), for
 * "This is right" and Undo. A value that is not in that form (an amount printed "1.250") is
 * undefined: the family types one instead.
 */
export function shownToPaise(shown: string): string | undefined {
  const match = /^(-?)(\d+)\.(\d{2})$/.exec(shown.trim());
  if (!match) return undefined;
  return paiseOf(match[1] === "-", match[2]!, match[3]!);
}

/** The paise of a shown value as a number for `Money`, or undefined when it is not one. */
export function shownPaise(shown: string): number | undefined {
  const paise = shownToPaise(shown);
  return paise === undefined ? undefined : Number(paise);
}

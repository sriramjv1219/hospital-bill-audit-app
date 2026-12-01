import "server-only";
import { PAISE_BOUND } from "@/contracts/server/money/policy";

/**
 * The result of parsing a printed amount (BR2.1, BR2.2): a value in whole paise, an ambiguous
 * text that could mean two amounts (no value, sent to the family to confirm), or text that is not
 * an amount at all (no value).
 */
export type AmountParse =
  | { readonly kind: "value"; readonly paise: number }
  | { readonly kind: "ambiguous" }
  | { readonly kind: "invalid" };

/** How the field the amount is read into treats a negative mark. */
export interface AmountOptions {
  /** The field may be negative (money field policy): a credit mark makes the value negative. */
  readonly signed?: boolean;
  /**
   * The field is stored positive and subtracted (a discount): a credit mark is dropped, since a
   * discount printed as "-780.00" or "(780.00)" still means 780.00 off.
   */
  readonly subtracted?: boolean;
}

const PLAIN = /^\d+(?:\.\d{1,2})?$/;
/** Indian grouping: 1,25,000.00 and 12,34,56,789 (lakh and crore). */
const INDIAN = /^\d{1,2}(?:,\d{2})*,\d{3}(?:\.\d{1,2})?$/;
/** International grouping: 125,000.00. */
const INTERNATIONAL = /^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/;
/** A dot followed by exactly three digits (1.250): a thousands dot or three decimals. */
const DOT_THOUSANDS = /^\d{1,3}(?:\.\d{3})+$/;
/** A decimal comma (12,50 or 1.234,5). */
const DECIMAL_COMMA = /^(?:\d+|\d{1,3}(?:\.\d{3})+),\d{1,2}$/;

/** Big-integer constants (the build targets ES2017, which has no `100n` literals). */
const HUNDRED = BigInt(100);
const ZERO = BigInt(0);

const AMBIGUOUS: AmountParse = Object.freeze({ kind: "ambiguous" });
const INVALID: AmountParse = Object.freeze({ kind: "invalid" });

/** The longest text read as an amount; anything longer is not one. */
const MAX_AMOUNT_TEXT = 64;

/**
 * Removes the first of `marks` (lower case) that ends `s` right after a digit or a space, and the
 * spaces before it; undefined when none does. Plain string work, no backtracking pattern.
 */
function dropTrailingMark(s: string, marks: readonly string[]): string | undefined {
  const lower = s.toLowerCase();
  for (const mark of marks) {
    if (!lower.endsWith(mark)) continue;
    const before = s.slice(0, s.length - mark.length);
    const last = before.at(-1) ?? "";
    if (/[\d\s]/.test(last)) return before.trimEnd();
  }
  return undefined;
}

/** Strips currency marks and sign marks; returns the bare number text and whether it is a credit. */
function strip(text: string): { body: string; credit: boolean } | undefined {
  if (text.length > MAX_AMOUNT_TEXT) return undefined;
  let s = text
    .normalize("NFKC")
    .replace(/\u2212/g, "-")
    .trim();
  let credit = false;
  if (s.startsWith("(") && s.endsWith(")")) {
    credit = true;
    s = s.slice(1, -1).trim();
  }
  const withoutCredit = dropTrailingMark(s, ["cr.", "cr"]);
  if (withoutCredit !== undefined) {
    credit = true;
    s = withoutCredit;
  } else {
    s = dropTrailingMark(s, ["dr.", "dr"]) ?? s;
  }
  if (s.endsWith("/-")) s = s.slice(0, -2).trimEnd();
  for (let pass = 0; pass < 2; pass += 1) {
    if (s.startsWith("-")) {
      if (credit) return undefined; // two credit marks: not an amount
      credit = true;
      s = s.slice(1).trim();
    }
    const withoutCurrency = s.replace(/^(?:₹|rs\.?|inr)/i, "").trimStart();
    if (withoutCurrency === s) break;
    s = withoutCurrency;
  }
  s = dropTrailingMark(s, ["₹", "rs.", "rs", "inr"]) ?? s;
  if (s === "" || !/^[\d.,]+$/.test(s)) return undefined;
  return { body: s, credit };
}

/**
 * Parses a printed amount into whole paise (BR2.1): Indian (lakh and crore) or international
 * grouping, at most two decimals, an optional rupee sign, "Rs", "INR" or trailing "/-"; a trailing
 * "Cr", enclosing parentheses or a leading minus mark a credit, negative where the field is
 * signed. Arithmetic is on big integers, and a value beyond Rs 100 crore is refused (TS-4;
 * contracts BR2.3). A text that could mean two amounts is ambiguous and never guessed (BR2.2).
 */
export function parseAmount(text: string, options: AmountOptions = {}): AmountParse {
  const stripped = strip(text);
  if (!stripped) return INVALID;
  const { body, credit } = stripped;
  if (!(PLAIN.test(body) || INDIAN.test(body) || INTERNATIONAL.test(body))) {
    return DOT_THOUSANDS.test(body) || DECIMAL_COMMA.test(body) ? AMBIGUOUS : INVALID;
  }
  const [whole, fraction = ""] = body.replace(/,/g, "").split(".");
  const magnitude = BigInt(whole) * HUNDRED + BigInt(fraction.padEnd(2, "0"));
  if (magnitude > BigInt(PAISE_BOUND)) return INVALID;
  if (!credit || magnitude === ZERO) return { kind: "value", paise: Number(magnitude) };
  if (options.subtracted) return { kind: "value", paise: Number(magnitude) };
  if (!options.signed) return INVALID;
  return { kind: "value", paise: -Number(magnitude) };
}

/** Groups a whole-rupee digit string the Indian way: 12,34,56,789. */
function groupIndian(digits: string): string {
  if (digits.length <= 3) return digits;
  const last3 = digits.slice(-3);
  const rest = digits.slice(0, -3);
  return `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",")},${last3}`;
}

/** Groups a whole-rupee digit string the international way: 123,456,789. */
function groupInternational(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** The ways an amount may be printed, for formatting (tests and canonical values). */
export type AmountStyle = "plain" | "indian" | "international";

/**
 * Formats whole paise as rupees with two decimals, in a grouping style, exactly (big integers).
 * `plain` with no prefix is the canonical form this unit returns in its views ("7500.00").
 */
export function formatAmount(
  paise: number,
  style: AmountStyle = "plain",
  prefix: "" | "₹" | "Rs. " | "INR " = "",
): string {
  if (!Number.isSafeInteger(paise)) throw new RangeError("formatAmount needs whole paise");
  const negative = paise < 0;
  const magnitude = BigInt(Math.abs(paise));
  const whole = (magnitude / HUNDRED).toString();
  const fraction = (magnitude % HUNDRED).toString().padStart(2, "0");
  const grouped =
    style === "indian"
      ? groupIndian(whole)
      : style === "international"
        ? groupInternational(whole)
        : whole;
  return `${negative ? "-" : ""}${prefix}${grouped}.${fraction}`;
}

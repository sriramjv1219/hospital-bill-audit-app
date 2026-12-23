/*
 * Text to typed values and back, for the one-item forms and the CSV importer (internal-ui W6 step 3;
 * frontend-components section 5; code-generation Steps 21 and 22). Pure; no floating point for
 * money: rupees are read as digits and turned into whole paise.
 */

/** Why a cell or field could not be converted; each has catalogue text. */
export type ConvertReason =
  | "required"
  | "not-allowed"
  | "number"
  | "whole"
  | "rupees"
  | "date"
  | "word"
  | "key"
  | "value"
  | "review-before";

/** A conversion's answer. */
export type Converted<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly reason: ConvertReason };

const okv = <T>(value: T): Converted<T> => ({ ok: true, value });
const no = (reason: ConvertReason): Converted<never> => ({ ok: false, reason });

/** The most paise a library amount may hold (BR1.8: 100,000,000,000). */
export const MAX_PAISE = 100_000_000_000;

/**
 * Rupees as written (`1,25,000.50`, `125000`, `0.5`) to whole paise. Commas are digit grouping and
 * are dropped; at most two decimals; no sign, no spaces inside, no exponent.
 */
export function rupeesToPaise(text: string): Converted<number> {
  const trimmed = text.trim();
  if (trimmed === "") return no("required");
  const plain = trimmed.replace(/,/g, "");
  if (!/^\d{1,12}(\.\d+)?$/.test(plain) || /^,|,$|,,|,\./.test(trimmed)) return no("rupees");
  const [whole, fraction = ""] = plain.split(".");
  if (fraction.length > 2) return no("rupees");
  const paise = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (!Number.isSafeInteger(paise) || paise > MAX_PAISE) return no("rupees");
  return okv(paise);
}

/** Whole paise to rupees with en-IN grouping and two decimals, for an input's starting text. */
export function paiseToRupees(paise: number): string {
  const sign = paise < 0 ? "-" : "";
  const abs = Math.abs(Math.trunc(paise));
  const rupees = Math.floor(abs / 100);
  const rest = String(abs % 100).padStart(2, "0");
  return `${sign}${rupees.toLocaleString("en-IN")}.${rest}`;
}

/** `DD/MM/YYYY` to an ISO calendar date, checking the day exists. */
export function dayMonthYearToIso(text: string): Converted<string> {
  const trimmed = text.trim();
  if (trimmed === "") return no("required");
  const match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(trimmed);
  if (!match) return no("date");
  const [day, month, year] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    year < 1900 ||
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) {
    return no("date");
  }
  return okv(`${match[3]}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`);
}

/** An ISO calendar date to `DD/MM/YYYY`; other text is answered as it is. */
export function isoToDayMonthYear(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return match ? `${match[3]}/${match[2]}/${match[1]}` : iso;
}

/** A whole number, optionally bounded. */
export function toWhole(text: string, min?: number, max?: number): Converted<number> {
  const trimmed = text.trim();
  if (trimmed === "") return no("required");
  if (!/^-?\d{1,15}$/.test(trimmed)) return no("whole");
  const value = Number(trimmed);
  if ((min !== undefined && value < min) || (max !== undefined && value > max)) return no("value");
  return okv(value);
}

/** A decimal with a dot, optionally bounded. */
export function toDecimal(text: string, min?: number, max?: number): Converted<number> {
  const trimmed = text.trim();
  if (trimmed === "") return no("required");
  if (!/^-?\d{1,15}(\.\d{1,12})?$/.test(trimmed)) return no("number");
  const value = Number(trimmed);
  if ((min !== undefined && value < min) || (max !== undefined && value > max)) return no("value");
  return okv(value);
}

/** One of the listed words. */
export function toWord(text: string, words: readonly string[]): Converted<string> {
  const trimmed = text.trim();
  if (trimmed === "") return no("required");
  return words.includes(trimmed) ? okv(trimmed) : no("word");
}

/** A list of texts split on `separator`, each trimmed, empty parts dropped. */
export function toList(text: string, separator: string | RegExp): string[] {
  return text
    .split(separator)
    .map((part) => part.trim())
    .filter((part) => part !== "");
}

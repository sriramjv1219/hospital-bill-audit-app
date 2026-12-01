import "server-only";

/** The largest quantity on one line (contracts `quantity`). */
export const MAX_QUANTITY = 1_000_000;

/** A big-integer constant (the build targets ES2017, which has no `1000n` literals). */
const THOUSAND = BigInt(1000);

const QUANTITY =
  /^(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,3}))?(?:\s*([A-Za-z][A-Za-z'’.]*(?:\s[A-Za-z]+)?))?$/;

/** A parsed quantity: the value, its exact thousandths, and the unit printed after it. */
export interface Quantity {
  readonly value: number;
  readonly thousandths: number;
  readonly unit?: string;
}

/**
 * Parses a printed quantity (BR2.4): a non-negative number with at most three decimals,
 * optionally grouped (1,000) and followed by a unit ("10 tab", "2 Nos"). A negative number, more
 * than three decimals or anything else has no value. `thousandths` is exact, for big-integer
 * arithmetic (TS-4).
 */
export function parseQuantity(text: string): Quantity | undefined {
  const match = QUANTITY.exec(text.normalize("NFKC").trim());
  if (!match) return undefined;
  const whole = BigInt(match[1].replace(/,/g, ""));
  const thousandths = whole * THOUSAND + BigInt((match[2] ?? "").padEnd(3, "0"));
  if (thousandths > BigInt(MAX_QUANTITY) * THOUSAND) return undefined;
  const exact = Number(thousandths);
  const unit = match[3]?.replace(/\.$/, "");
  return { value: exact / 1000, thousandths: exact, ...(unit ? { unit } : {}) };
}

/**
 * Parses a stated percentage ("10%", "12.5 %", "10"), 0 to 100 with at most two decimals, as
 * hundredths of a percent so it stays exact.
 */
export function parsePercent(text: string): { value: number; hundredths: number } | undefined {
  const match = /^(\d{1,3})(?:\.(\d{1,2}))?\s*%?$/.exec(text.normalize("NFKC").trim());
  if (!match) return undefined;
  const hundredths = Number(match[1]) * 100 + Number((match[2] ?? "").padEnd(2, "0"));
  if (hundredths > 10_000) return undefined;
  return { value: hundredths / 100, hundredths };
}

import "server-only";

/**
 * The only rounding helper for money: rounds a fractional paise value to a whole paisa,
 * halves away from zero (BR2.5, NFR6.1). Call it once, at the end of a calculation.
 *
 * A value that is not a finite number is a programming fault and throws; the unit
 * boundary turns that into `INTERNAL` (BR1.5).
 */
export function roundPaise(value: number): number {
  if (!Number.isFinite(value)) {
    throw new RangeError("roundPaise needs a finite number");
  }
  const rounded = Math.sign(value) * Math.round(Math.abs(value));
  // Avoid -0, which would serialise differently in some places.
  return rounded === 0 ? 0 : rounded;
}

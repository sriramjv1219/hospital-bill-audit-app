// Dates and quantities typed by the family (BR6.1, BR6.3; frontend-components section 5): a date
// as DD/MM/YYYY, a real calendar date only, sent as YYYY-MM-DD; the discharge not before the
// admission; a quantity with up to three decimals, above 0.

/** True for a real calendar date (leap years included). */
function realDate(year: number, month: number, day: number): boolean {
  if (day < 1 || month < 1 || month > 12) return false;
  const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= days;
}

/** "09/10/2026" to "2026-10-09"; undefined for anything that is not a real DD/MM/YYYY date. */
export function ddmmyyyyToIso(text: string): string | undefined {
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(text.trim());
  if (!match) return undefined;
  const [day, month, year] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (year < 1900 || !realDate(year, month, day)) return undefined;
  return `${match[3]}-${match[2]}-${match[1]}`;
}

/** "2026-10-09" to "09/10/2026"; a value not in ISO form is given back unchanged. */
export function isoToDdmmyyyy(iso: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  return match ? `${match[3]}/${match[2]}/${match[1]}` : iso;
}

/** True when both ISO dates are given and the discharge is before the admission. */
export function dischargeBeforeAdmission(admission?: string, discharge?: string): boolean {
  return admission !== undefined && discharge !== undefined && discharge < admission;
}

/**
 * A quantity the family typed: digits with up to three decimals, above 0, with no grouping. The
 * normalised text is what is sent; undefined is refused and nothing is sent.
 */
export function parseQuantity(text: string): string | undefined {
  const trimmed = text.trim();
  if (!/^\d+(\.\d{1,3})?$/.test(trimmed)) return undefined;
  if (Number(trimmed) <= 0) return undefined;
  return trimmed.replace(/^0+(?=\d)/, "");
}

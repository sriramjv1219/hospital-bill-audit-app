import "server-only";

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/** The IST calendar day (`yyyy-mm-dd`) of an instant (BR5.2; NFR13.1). */
export function istDay(at: Date | string): string {
  const ms = (typeof at === "string" ? new Date(at) : at).getTime();
  return new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
}

/** Adds whole days to a calendar day; used for the inherited review date (BR1.10). */
export function addDays(day: string, days: number): string {
  const ms = Date.parse(`${day}T00:00:00Z`) + days * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

/** True when `value` is a real calendar day written `yyyy-mm-dd`. */
export function isCalendarDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

/** A parsed snapshot label. */
export interface ParsedLabel {
  readonly number: number;
  readonly day: string;
}

/** Parses `<number>.<yyyy-mm-dd>` (BR5.2); `undefined` when it is not that shape or the day is not real. */
export function parseLabel(label: string): ParsedLabel | undefined {
  const match = /^([1-9][0-9]{0,8})\.(\d{4}-\d{2}-\d{2})$/.exec(label);
  if (!match || !isCalendarDay(match[2])) return undefined;
  return { number: Number(match[1]), day: match[2] };
}

/** Writes a label; uses only letters, digits, dots and hyphens (BR5.2). */
export function formatLabel(number: number, day: string): string {
  return `${number}.${day}`;
}

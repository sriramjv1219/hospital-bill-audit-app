import "server-only";

/*
 * Day-first dates and IST times (BR2.3; TS-5). Indian bills print the day first; this parser
 * never reads a date month first, and a day-first reading that is not a real date has no value.
 * India keeps no daylight saving, so IST is a fixed +05:30.
 */

/** The IST offset from UTC in minutes (+05:30). */
export const IST_OFFSET_MINUTES = 330;

const MONTHS: Readonly<Record<string, number>> = {
  jan: 1,
  january: 1,
  feb: 2,
  february: 2,
  mar: 3,
  march: 3,
  apr: 4,
  april: 4,
  may: 5,
  jun: 6,
  june: 6,
  jul: 7,
  july: 7,
  aug: 8,
  august: 8,
  sep: 9,
  sept: 9,
  september: 9,
  oct: 10,
  october: 10,
  nov: 11,
  november: 11,
  dec: 12,
  december: 12,
};

const NUMERIC = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/;
const NAMED = /^(\d{1,2})(?:st|nd|rd|th)?[\s-]+([A-Za-z]{3,9})\.?[\s,-]+(\d{2}|\d{4})$/;
const ISO = /^(\d{4})-(\d{2})-(\d{2})$/;

/** The longest text read as a date or a time; anything longer is not one. */
const MAX_DATE_TEXT = 64;

const pad2 = (n: number) => String(n).padStart(2, "0");

/** The ISO calendar date for a day, month and year, or undefined when it is not a real date. */
function realDate(day: number, month: number, year: number): string | undefined {
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1) return undefined;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return undefined;
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

const fullYear = (text: string) => (text.length === 2 ? 2000 + Number(text) : Number(text));

/**
 * Parses a printed date, day first (BR2.3): dd/mm/yyyy, dd-mm-yy, dd.mm.yyyy, dd Mon yyyy, and the
 * ISO form yyyy-mm-dd (year first, never month first). Two-digit years mean 20xx. Returns the ISO
 * calendar date, or undefined when the text is not one of these forms or not a real date.
 */
export function parseDate(text: string): string | undefined {
  if (text.length > MAX_DATE_TEXT) return undefined;
  const s = text.normalize("NFKC").trim();
  const numeric = NUMERIC.exec(s);
  if (numeric) return realDate(Number(numeric[1]), Number(numeric[2]), fullYear(numeric[3]));
  const named = NAMED.exec(s);
  if (named) {
    const month = MONTHS[named[2].toLowerCase()];
    return month ? realDate(Number(named[1]), month, fullYear(named[3])) : undefined;
  }
  const iso = ISO.exec(s);
  if (iso) return realDate(Number(iso[3]), Number(iso[2]), Number(iso[1]));
  return undefined;
}

/** A time of day in IST. */
export interface TimeOfDay {
  readonly hours: number;
  readonly minutes: number;
}

const TIME =
  /^(\d{1,2})[:.](\d{2})(?::(\d{2}))?(?:\s*(am|pm|a\.m\.|p\.m\.))?(?:\s*(?:hrs?|hours))?$/i;

/**
 * Parses a printed time of day in IST: 10:30, 23.30, 9:05 pm, 10:30 hrs. A 12-hour time needs an
 * hour from 1 to 12. Returns undefined for any other text.
 */
export function parseTime(text: string): TimeOfDay | undefined {
  if (text.length > MAX_DATE_TEXT) return undefined;
  const match = TIME.exec(text.normalize("NFKC").trim());
  if (!match) return undefined;
  let hours = Number(match[1]);
  const minutes = Number(match[2]);
  const seconds = match[3] === undefined ? 0 : Number(match[3]);
  if (minutes > 59 || seconds > 59) return undefined;
  const meridiem = match[4]?.toLowerCase().replace(/\./g, "");
  if (meridiem) {
    if (hours < 1 || hours > 12) return undefined;
    if (meridiem === "am") hours = hours === 12 ? 0 : hours;
    else hours = hours === 12 ? 12 : hours + 12;
  } else if (hours > 23) {
    return undefined;
  }
  return { hours, minutes };
}

/** The UTC instant (seconds precision, `Z`) of an IST date and time (BR2.3). */
export function istToInstant(date: string, time: TimeOfDay): string {
  const [year, month, day] = date.split("-").map(Number);
  const utc =
    Date.UTC(year, month - 1, day, time.hours, time.minutes) - IST_OFFSET_MINUTES * 60_000;
  return new Date(utc).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * Parses a printed date with a time ("01/11/2026 10:30", "01-Nov-2026, 9:05 pm"), day first, the
 * time in IST. Returns the date and the time of day, or undefined.
 */
export function parseDateTime(text: string): { date: string; time: TimeOfDay } | undefined {
  if (text.length > MAX_DATE_TEXT) return undefined;
  // One space between words, and the ISO "T" as a space; then try each split into date and time.
  const s = text
    .normalize("NFKC")
    .trim()
    .replace(/[\s,]+/g, " ")
    .replace(/^(\d{4}-\d{2}-\d{2})T/, "$1 ");
  for (let i = s.indexOf(" "); i > 0; i = s.indexOf(" ", i + 1)) {
    const date = parseDate(s.slice(0, i));
    const time = date ? parseTime(s.slice(i + 1)) : undefined;
    if (date && time) return { date, time };
  }
  return undefined;
}

/** The calendar days from one ISO date to another, counting both ends (Q5 A). */
export function calendarDaysInclusive(from: string, to: string): number {
  const start = Date.parse(`${from}T00:00:00Z`);
  const end = Date.parse(`${to}T00:00:00Z`);
  return Math.round((end - start) / 86_400_000) + 1;
}

// Browser-safe date and time formatting (internal-ui NFR Design R-16). Moved from
// `units/findings-report/format/dateTime.ts`, which re-exports both names with no change in
// behaviour; the internal pages' `DateTime` part uses the same functions.

/*
 * Dates and times in Indian Standard Time, UTC+05:30 all year (TS-6; NFR13.1). No `Intl`: the
 * offset is fixed, so the output is the same on every server and in every locale.
 */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

function istParts(instant: string | Date) {
  const ms =
    (typeof instant === "string" ? Date.parse(instant) : instant.getTime()) + IST_OFFSET_MS;
  if (!Number.isFinite(ms)) throw new RangeError("not an instant");
  const d = new Date(ms);
  return {
    day: d.getUTCDate(),
    month: MONTHS[d.getUTCMonth()],
    year: d.getUTCFullYear(),
    hour: String(d.getUTCHours()).padStart(2, "0"),
    minute: String(d.getUTCMinutes()).padStart(2, "0"),
  };
}

/** An instant as IST, for example `12 Mar 2026, 14:30 IST`. */
export function formatIstDateTime(instant: string | Date): string {
  const p = istParts(instant);
  return `${p.day} ${p.month} ${p.year}, ${p.hour}:${p.minute} IST`;
}

/** The IST calendar day of an instant, for example `12 Mar 2026` (letters are dated in IST). */
export function formatIstDate(instant: string | Date): string {
  const p = istParts(instant);
  return `${p.day} ${p.month} ${p.year}`;
}

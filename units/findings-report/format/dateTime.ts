import "@/units/findings-report/boundary";

// `formatIstDateTime` and `formatIstDate` moved to the browser-safe
// `contracts/shared/format/dateTime.ts` (internal-ui NFR Design R-16) and are re-exported here.
export { formatIstDate, formatIstDateTime } from "@/contracts/shared/format/dateTime";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** A calendar date as printed on a bill (`2026-03-12`), written as `12 Mar 2026`. */
export function formatCalendarDate(date: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!match) throw new RangeError("not a calendar date");
  const month = MONTHS[Number(match[2]) - 1];
  if (!month) throw new RangeError("not a calendar date");
  return `${Number(match[3])} ${month} ${match[1]}`;
}

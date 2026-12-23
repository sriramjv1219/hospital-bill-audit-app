import { formatIstDate, formatIstDateTime } from "@/contracts/shared/format/dateTime";

/*
 * An instant in Indian Standard Time (internal-ui code-generation Step 17; TS-6), inside a `<time>`
 * element whose `dateTime` is the instant as given. A value that is not an instant draws a dash.
 */
export function DateTime({
  value,
  dateOnly = false,
}: {
  readonly value: string | null | undefined;
  readonly dateOnly?: boolean;
}) {
  if (!value) return <span aria-label="no date">—</span>;
  let text: string;
  try {
    text = dateOnly ? formatIstDate(value) : formatIstDateTime(value);
  } catch {
    return <span aria-label="no date">—</span>;
  }
  return <time dateTime={value}>{text}</time>;
}

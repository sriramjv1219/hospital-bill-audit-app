// Money that family-ui formats itself (BR9.3): paise as ₹ with lakh grouping through the shared
// formatter, in tabular figures. Text that arrives already formatted in the report is never
// re-formatted.
import { formatRupees } from "@/contracts/shared/format/money";

/** An amount in whole paise. */
export function Money({ paise, testId }: { readonly paise: number; readonly testId?: string }) {
  return (
    <span className="tabular-nums" data-testid={testId}>
      {formatRupees(paise)}
    </span>
  );
}

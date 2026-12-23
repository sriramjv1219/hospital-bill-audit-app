import { formatRupees } from "@/contracts/shared/format/money";

/*
 * An amount in whole paise as Indian rupees (internal-ui code-generation Step 17; TS-5): the shared
 * formatter, so the internal pages and the report write money the same way. A value that is not a
 * whole number of paise draws a dash, never a guessed amount.
 */
export function Money({ paise }: { readonly paise: number | bigint | null | undefined }) {
  if (paise === null || paise === undefined) return <span aria-label="no amount">—</span>;
  if (typeof paise === "number" && !Number.isSafeInteger(paise)) {
    return <span aria-label="no amount">—</span>;
  }
  return <span data-testid="money">{formatRupees(paise)}</span>;
}

import "server-only";
import type { LineId } from "@/contracts/types/ids";
import type {
  BillDocument,
  BillLine,
  BillTotals,
  UnreadLineRecord,
} from "@/units/bill-analysis/model/billModel";
import { normaliseBillNumber } from "@/units/bill-analysis/builder/pages";
import { normaliseText } from "@/units/bill-analysis/parse/normalise";

/*
 * W2 step 11: carried-in bills, the case total and the unassessed amount (BR3.6 to BR3.8;
 * Functional Design R-12). Sums are big integers and only the final result is a number (TS-4).
 */

const ZERO = BigInt(0);
const big = (n: number | undefined) => BigInt(n ?? 0);
const magnitude = (n: bigint) => (n < ZERO ? -n : n);

/**
 * A bill's total (BR3.6): its printed net total, else its gross total minus discounts plus
 * round-off. A bill that prints only the amount payable (a pharmacy counter bill) is taken as
 * that amount plus the advances, payments and insurer-approved amount it lists, which is the
 * same bill total before credits. Undefined when nothing readable is printed.
 */
export function billTotalOf(totals: BillTotals): number | undefined {
  if (totals.netTotal?.value !== undefined) return totals.netTotal.value;
  if (totals.grossTotal?.value !== undefined) {
    return Number(
      big(totals.grossTotal.value) - big(totals.discounts?.value) + big(totals.roundOff?.value),
    );
  }
  if (totals.patientPayable?.value !== undefined) {
    return Number(
      big(totals.patientPayable.value) +
        big(totals.advances?.value) +
        big(totals.amountPaid?.value) +
        big(totals.insurerApproved?.value),
    );
  }
  return undefined;
}

/** Lines that count in a bill's sums: every line but round-off lines. */
const counted = (lines: readonly BillLine[]) => lines.filter((l) => l.lineKind !== "round-off");

/** A line's amount on the gross basis: its printed gross, else its net (R-12). */
export const grossOf = (line: BillLine) => line.grossAmount?.value ?? line.netAmount.value;

/**
 * The sums of a bill's lines on both bases (R-12): line gross amounts and line net amounts,
 * round-off lines left out. Undefined when any line's amount has no value.
 */
export function lineSums(lines: readonly BillLine[]): { gross: bigint; net: bigint } | undefined {
  let gross = ZERO;
  let net = ZERO;
  for (const line of counted(lines)) {
    const g = grossOf(line);
    if (g === undefined || line.netAmount.value === undefined) return undefined;
    gross += BigInt(g);
    net += BigInt(line.netAmount.value);
  }
  return { gross, net };
}

/** A bill's round-off: its printed round-off, else the sum of its round-off lines. */
export function roundOffOf(totals: BillTotals, lines: readonly BillLine[]): bigint {
  if (totals.roundOff?.value !== undefined) return BigInt(totals.roundOff.value);
  return lines
    .filter((l) => l.lineKind === "round-off")
    .reduce((sum, l) => sum + big(l.netAmount.value), ZERO);
}

/**
 * Which line sums the printed gross total matched within the tolerance (R-12): the line gross
 * amounts, else the line net amounts, plus round-off; `none` when neither did or it cannot be
 * told. `extra` is money that belongs to the lines but was not read (readable unread amounts).
 */
export function totalBasisOf(
  totals: BillTotals,
  lines: readonly BillLine[],
  tolerancePaise: number,
  extra: bigint = ZERO,
): "gross" | "net" | "none" {
  const target = totals.grossTotal?.value;
  const sums = lineSums(lines);
  if (target === undefined || !sums) return "none";
  const roundOff = roundOffOf(totals, lines);
  const within = (sum: bigint) =>
    magnitude(sum + extra + roundOff - BigInt(target)) <= BigInt(tolerancePaise);
  if (within(sums.gross)) return "gross";
  if (within(sums.net)) return "net";
  return "none";
}

/**
 * A checked bill's unassessed amount (BR3.8; R-12): 0 with no unread line; otherwise the amounts
 * readable on its unread lines, plus, when an unread line's amount is not readable, what the
 * bill's line basis leaves unexplained: max(0, basis - read lines - readable amounts). The basis
 * is the gross total when printed, else the bill total (the net total, or the amount payable
 * plus credits, `billTotalOf`) + bill discounts - round-off - bill taxes, measured before
 * bill-level adjustments so a bill-level discount never hides an unread line.
 * The read lines are summed on the basis that matched, or gross when neither did.
 */
export function unassessedOf(
  totals: BillTotals,
  lines: readonly BillLine[],
  unread: readonly UnreadLineRecord[],
  tolerancePaise: number,
): number {
  if (unread.length === 0) return 0;
  const readable = unread.reduce((sum, u) => sum + big(u.amount), ZERO);
  if (unread.every((u) => u.amount !== undefined)) return Number(readable);
  const total = totals.grossTotal?.value === undefined ? billTotalOf(totals) : undefined;
  const basis =
    totals.grossTotal?.value !== undefined
      ? BigInt(totals.grossTotal.value)
      : total !== undefined
        ? BigInt(total) +
          big(totals.discounts?.value) -
          big(totals.roundOff?.value) -
          big(totals.taxes?.value)
        : undefined;
  const sums = lineSums(lines);
  if (basis === undefined || !sums) return Number(readable);
  const matched = totalBasisOf(totals, lines, tolerancePaise, readable);
  const read = matched === "net" ? sums.net : sums.gross;
  const gap = basis - read - readable;
  return Number(readable + (gap > ZERO ? gap : ZERO));
}

const NAMES_A_BILL =
  /\b(?:as per|per|vide|see|against)\s+(?:the\s+)?(?:attached\s+|separate\s+|enclosed\s+)?bill\b|\b(?:pharmacy|medicine|medicines|chemist|drug)s?\s+bills?\b/;

/**
 * Marks separate bills carried in by a primary-bill line (BR3.7): a line whose description names
 * a bill (its number, or wording such as "pharmacy as per bill") and whose net amount is within
 * `calculationTolerancePaise` of that bill's total becomes a carry-in line, and the bill leaves
 * the case total. A number match is tried before a wording match; each line carries one bill.
 */
export function markCarriedIn(
  documents: BillDocument[],
  lines: BillLine[],
  tolerancePaise: number,
): void {
  const primary = documents.find((d) => d.role === "primary-hospital");
  if (!primary) return;
  const candidates = lines.filter(
    (l) => l.billDocumentId === primary.billDocumentId && l.lineKind === "charge",
  );
  const used = new Set<LineId>();
  for (const other of documents) {
    if (other === primary || !other.checked || other.role === "interim-hospital") continue;
    const total = billTotalOf(other.totals);
    if (total === undefined) continue;
    const number = other.billNumber ? normaliseBillNumber(other.billNumber) : undefined;
    const closeEnough = (l: BillLine) =>
      l.netAmount.value !== undefined &&
      magnitude(BigInt(l.netAmount.value) - BigInt(total)) <= BigInt(tolerancePaise);
    const free = candidates.filter((l) => !used.has(l.lineId) && closeEnough(l));
    const byNumber =
      number && number.length >= 3
        ? free.find((l) => normaliseBillNumber(l.originalDescription).includes(number))
        : undefined;
    const line =
      byNumber ?? free.find((l) => NAMES_A_BILL.test(normaliseText(l.originalDescription)));
    if (!line) continue;
    used.add(line.lineId);
    line.lineKind = "carry-in";
    other.carriedInByLineId = line.lineId;
    other.inCaseTotal = false;
  }
}

/**
 * The case total (BR3.6): the primary bill's total plus each other checked bill in the case total.
 * Undefined when there is no primary bill or it has no readable total.
 */
export function caseTotalOf(documents: readonly BillDocument[]): number | undefined {
  const primary = documents.find((d) => d.role === "primary-hospital");
  const primaryTotal = primary ? billTotalOf(primary.totals) : undefined;
  if (!primary || primaryTotal === undefined) return undefined;
  let total = BigInt(primaryTotal);
  for (const doc of documents) {
    if (doc === primary || !doc.checked || !doc.inCaseTotal) continue;
    total += big(billTotalOf(doc.totals));
  }
  return Number(total);
}

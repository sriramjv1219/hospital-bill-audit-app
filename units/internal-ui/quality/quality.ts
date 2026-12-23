import { hasText, t, tf } from "@/text/catalogue";

/*
 * The accuracy-run and promotion answers as the quality pages draw them (internal-ui W16, W17;
 * BR5.1; code-generation Steps 26 and 27). The page's ✓ and ✗ only mirror the run's figures; the
 * API's gate decides (W17 step 4).
 */

/** The fewest bills with the error, and without it, a promotion needs (BR8.3, BR8.4). */
export const MIN_WITH_ERROR = 10;
export const MIN_WITHOUT = 30;

/** The precision target of a check's class (BR8.4): 90%, or 75% for Worth asking. */
export function precisionTarget(checkClass: string): number {
  return checkClass === "worth-asking" ? 0.75 : 0.9;
}

/** `a >= b` for two fractions, without float noise at the boundary (90.0% passes 0.9). */
export function atLeast(a: number, b: number): boolean {
  return Math.round(a * 1e9) >= Math.round(b * 1e9);
}

/** A fraction as a percentage with one decimal: 0.9166 is "91.7%". */
export function percent(fraction: number): string {
  return `${(Math.round(fraction * 1000) / 10).toFixed(1)}%`;
}

/** One run in the runs list. */
export interface RunSummary {
  readonly accuracyRunId: string;
  readonly ranAt: string;
  readonly bills: number;
  readonly realBills: number;
  readonly withdrawnSince: number;
  readonly serviceApproved: boolean;
  readonly checksMeasured: number;
  readonly lineAccuracyPdf: number;
  readonly lineAccuracyPhoto: number;
  readonly ruleLibraryVersion: string;
}

/** One check's figures in a run. */
export interface CheckFigures {
  readonly checkId: string;
  readonly billsWithError: number;
  readonly billsWithout: number;
  readonly precision: number;
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const str = (v: unknown): string => (typeof v === "string" ? v : "");
const record = (v: unknown): Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const RUN_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** One run summary, or undefined. */
export function toRunSummary(raw: unknown): RunSummary | undefined {
  const r = record(raw);
  const accuracyRunId = str(r.accuracyRunId);
  if (!RUN_ID.test(accuracyRunId)) return undefined;
  return {
    accuracyRunId,
    ranAt: str(r.ranAt),
    bills: num(r.bills),
    realBills: num(r.realBills),
    withdrawnSince: num(r.withdrawnSince),
    serviceApproved: r.serviceApproved === true,
    checksMeasured: num(r.checksMeasured),
    lineAccuracyPdf: num(r.lineAccuracyPdf),
    lineAccuracyPhoto: num(r.lineAccuracyPhoto),
    ruleLibraryVersion: str(r.ruleLibraryVersion),
  };
}

/** The runs of `GET accuracy-runs`, newest run date first. */
export function runsOf(answer: unknown): RunSummary[] {
  const runs = record(answer).runs;
  const out = Array.isArray(runs) ? runs.flatMap((r) => toRunSummary(r) ?? []) : [];
  return out.sort((a, b) => (a.ranAt < b.ranAt ? 1 : a.ranAt > b.ranAt ? -1 : 0));
}

/** One check's figures in a run detail, or undefined when the run did not measure it. */
export function figuresOf(detail: unknown, checkId: string): CheckFigures | undefined {
  const perCheck = record(detail).perCheck;
  if (!Array.isArray(perCheck)) return undefined;
  const found = perCheck.map(record).find((c) => c.checkId === checkId);
  if (!found) return undefined;
  return {
    checkId,
    billsWithError: num(found.billsWithError),
    billsWithout: num(found.billsWithout),
    precision: num(found.precision),
  };
}

/** The three gate rows of a check's figures (W17 step 2). */
export interface GateRows {
  readonly withError: { readonly value: number; readonly pass: boolean };
  readonly without: { readonly value: number; readonly pass: boolean };
  readonly precision: { readonly value: number; readonly target: number; readonly pass: boolean };
  readonly allPass: boolean;
}

export function gateRows(figures: CheckFigures, checkClass: string): GateRows {
  const target = precisionTarget(checkClass);
  const withError = {
    value: figures.billsWithError,
    pass: figures.billsWithError >= MIN_WITH_ERROR,
  };
  const without = { value: figures.billsWithout, pass: figures.billsWithout >= MIN_WITHOUT };
  const precision = { value: figures.precision, target, pass: atLeast(figures.precision, target) };
  return {
    withError,
    without,
    precision,
    allPass: withError.pass && without.pass && precision.pass,
  };
}

/** Why "Make live" is disabled, in words, or undefined when every row passes (AC10.1.3). */
export function disabledReasons(rows: GateRows): string | undefined {
  const reasons = [
    ...(rows.withError.pass ? [] : [t("internal.promote.reason.with-error")]),
    ...(rows.without.pass ? [] : [t("internal.promote.reason.without")]),
    ...(rows.precision.pass ? [] : [t("internal.promote.reason.precision")]),
  ];
  return reasons.length > 0
    ? tf("internal.promote.disabled", { reasons: reasons.join("; ") })
    : undefined;
}

/** One promotion record. */
export interface PromotionRow {
  readonly promotionId: string;
  readonly checkId: string;
  readonly accuracyRunId: string;
  readonly billsWithError: number;
  readonly billsWithout: number;
  readonly measuredPrecision: number;
  readonly target: number;
  readonly state: string;
  readonly requestedAt: string;
  readonly withdrawnSince: number;
}

/** One promotion view, or undefined. */
export function toPromotionRow(raw: unknown): PromotionRow | undefined {
  const r = record(raw);
  const promotionId = str(r.promotionId);
  if (!/^prm_[A-Za-z0-9_-]{22}$/.test(promotionId)) return undefined;
  return {
    promotionId,
    checkId: str(r.checkId),
    accuracyRunId: str(r.accuracyRunId),
    billsWithError: num(r.billsWithError),
    billsWithout: num(r.billsWithout),
    measuredPrecision: num(r.measuredPrecision),
    target: num(r.target),
    state: str(r.state),
    requestedAt: str(r.requestedAt),
    withdrawnSince: num(r.withdrawnSince),
  };
}

/** The records of `GET promotions`, newest request first. */
export function promotionsOf(answer: unknown): PromotionRow[] {
  const list = record(answer).promotions;
  const out = Array.isArray(list) ? list.flatMap((p) => toPromotionRow(p) ?? []) : [];
  return out.sort((a, b) =>
    a.requestedAt < b.requestedAt ? 1 : a.requestedAt > b.requestedAt ? -1 : 0,
  );
}

/** The shortfalls of a `PROMOTION_GATE_FAILED` refusal in words (W17 step 4). */
export function shortfallLines(details: Readonly<Record<string, unknown>> | undefined): string[] {
  const list = details?.shortfalls;
  if (!Array.isArray(list)) return [];
  return list.slice(0, 20).flatMap((raw) => {
    const s = record(raw);
    const kind = str(s.kind);
    const key = `internal.promote.shortfall.${kind}`;
    if (!hasText(key)) return [];
    const show = (v: unknown) => (kind === "precision" ? percent(num(v)) : String(num(v)));
    return [tf(key, { measured: show(s.measured), required: show(s.required) })];
  });
}

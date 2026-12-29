// The progress estimate (BR5.2; US3.9; NFR1.1, NFR2.1; S9). Pure: the start is the first moment this
// tab saw the job queued or running, because `Progress` carries no time; after a reload the count
// restarts and the server's `tooLong` still switches to "Taking longer than usual" on time.

/** One minute. */
const MINUTE_MS = 60_000;

/** What the estimate is worked out from. */
export interface EstimateInput {
  readonly firstLookReady: boolean;
  /** True when this tab sent a photo, undefined when it does not know (after a reload). */
  readonly photoSent?: boolean;
}

/** The target in minutes: 15 to the full report once the first look is ready, 10 for photos, else 5. */
export function targetMinutes(input: EstimateInput): 5 | 10 | 15 {
  if (input.firstLookReady) return 15;
  return input.photoSent === false ? 5 : 10;
}

/**
 * The whole minutes left, rounded up; 0 or less once the target has passed. A start later than
 * the screen's clock (the clock ticks every 5 s) counts as no time passed, never as extra time.
 */
export function remainingMinutes(target: number, startMs: number, nowMs: number): number {
  return Math.ceil((target * MINUTE_MS - Math.max(0, nowMs - startMs)) / MINUTE_MS);
}

/** The estimate line: minutes left, or "Taking longer than usual" (BR5.3). */
export type EstimateLine =
  { readonly kind: "minutes"; readonly minutes: number } | { readonly kind: "longer" };

/** The line to show for a queued or running job. */
export function estimateLine(
  input: EstimateInput & { readonly tooLong: boolean },
  startMs: number,
  nowMs: number,
): EstimateLine {
  const minutes = remainingMinutes(targetMinutes(input), startMs, nowMs);
  return minutes >= 1 && !input.tooLong ? { kind: "minutes", minutes } : { kind: "longer" };
}

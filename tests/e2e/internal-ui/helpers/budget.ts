// The pure parts of the page-weight and layout checks (code-generation Step 48; NFR11.1 to NFR11.3;
// performance-design sections 6 and 7). No Playwright import, so Jest tests them
// (tests/unit/internal-ui/e2eHelpers.test.ts).

/** 300 KB of compressed first-load JavaScript per page (300 × 1,024 bytes). */
export const PAGE_BUDGET_BYTES = 300 * 1024;
/** The scoped exception of the two chart pages (Q8a B): 500 KB. */
export const CHART_PAGE_BUDGET_BYTES = 500 * 1024;
/** The class name Recharts' own code always holds: the chart code's marker. */
export const CHART_MARKER = "recharts-wrapper";
/** The only pages that load Recharts. */
export const CHART_PAGES: ReadonlySet<string> = new Set([
  "/internal/quality/dashboard",
  "/internal/quality/runs/{runId}",
]);

/** A page's limit. */
export function budgetFor(pattern: string): number {
  return CHART_PAGES.has(pattern) ? CHART_PAGE_BUDGET_BYTES : PAGE_BUDGET_BYTES;
}

/** The five largest scripts, for a failure message: "name (bytes), …". */
export function largestScripts(scripts: readonly { url: string; bytes: number }[]): string {
  return [...scripts]
    .sort((a, b) => b.bytes - a.bytes)
    .slice(0, 5)
    .map((s) => `${s.url.split("/").pop() ?? s.url} (${s.bytes})`)
    .join(", ");
}

/** The narrowest width and the text size of the layout check (AC7.8.5; WCAG 1.4.10, 1.4.4). */
export const NARROW_WIDTH = 320;
export const TEXT_ZOOM = "200%";
/** The smallest tap target (AC7.8.6; BR6.7). */
export const MIN_TARGET = 44;

/** One control the layout check measured. */
export interface MeasuredTarget {
  readonly what: string;
  readonly width: number;
  readonly height: number;
  /** A link inside running text: exempt from the size rule (WCAG 2.5.8 inline exception). */
  readonly inline: boolean;
}

/** The controls smaller than 44 × 44 CSS px, inline links excepted (half-pixel rounding allowed). */
export function smallTargets(targets: readonly MeasuredTarget[]): string[] {
  return targets
    .filter((t) => !t.inline && (t.width < MIN_TARGET - 0.5 || t.height < MIN_TARGET - 0.5))
    .map((t) => `${t.what} ${Math.round(t.width)}x${Math.round(t.height)}`);
}

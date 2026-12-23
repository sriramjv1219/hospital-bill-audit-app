// In-page timing marks for the internal-ui speed specs (code-generation Step 50; performance-design
// section 9). An init script watches the page as it is built and keeps `performance.now()` (time
// since the navigation began, the browser's own clock) when a selector first matches. Synthetic
// data only; nothing is sent anywhere.
import type { Page } from "@playwright/test";

/** What to watch: a name and a CSS selector; `unless` must not match at the same time. */
export interface MarkWatch {
  readonly name: string;
  readonly selector: string;
  readonly unless?: string;
}

/** Installs the watcher for every later navigation of `page`. */
export async function watchMarks(page: Page, watches: readonly MarkWatch[]): Promise<void> {
  await page.addInitScript((list: readonly MarkWatch[]) => {
    const marks: Record<string, number> = {};
    (window as unknown as { __perfMarks: Record<string, number> }).__perfMarks = marks;
    const check = () => {
      for (const w of list) {
        if (marks[w.name] !== undefined) continue;
        if (!document.querySelector(w.selector)) continue;
        if (w.unless && document.querySelector(w.unless)) continue;
        marks[w.name] = performance.now();
      }
    };
    new MutationObserver(check).observe(document, {
      childList: true,
      subtree: true,
      attributes: true,
    });
    check();
  }, watches);
}

/** The marks of the current page load (name to milliseconds since the navigation began). */
export async function marksOf(page: Page): Promise<Record<string, number>> {
  return page.evaluate(
    () => (window as unknown as { __perfMarks?: Record<string, number> }).__perfMarks ?? {},
  );
}

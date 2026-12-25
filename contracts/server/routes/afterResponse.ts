import "server-only";
import { after } from "next/server";

/**
 * Runs `task` once the response has been sent, through Next.js `after()` (node_modules/next/dist/
 * docs/01-app/03-api-reference/04-functions/after.md). Used by the processing routes to flush
 * case-processing's call counts when a minute has passed since the last flush (case-processing
 * code-generation Step 45; Infrastructure Design review-02 R-16 via Q4 A).
 *
 * Outside a request scope (a route handler called directly, as the route tests do) `after()`
 * throws; the task then runs at once, so the work is never dropped. Any other error is thrown.
 */
export function afterResponse(
  task: () => void,
  schedule: (task: () => void) => void = after,
): void {
  try {
    schedule(task);
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes("outside a request scope"))
      throw error;
    task();
  }
}

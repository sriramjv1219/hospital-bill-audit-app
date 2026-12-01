import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import { ok } from "@/contracts/server/errors/result";
import type { AnalysisSettings } from "@/units/bill-analysis/model/settings";
import type { PageInBuild } from "@/units/bill-analysis/builder/pages";
import { openSealed } from "@/units/bill-analysis/vault/open";
import type { KeyRing } from "@/units/bill-analysis/vault/keyRing";

/**
 * The 10-year band of a printed age (BR3.10): floor(age / 10) x 10 to that plus 9, so 34 is
 * `30-39`; an age in months or days, or under one year, is `0-9`. Undefined when the text is not
 * an age (or above 120).
 */
export function ageBandOf(printed: string): string | undefined {
  const text = printed.normalize("NFKC").trim().toLowerCase();
  const match =
    /^(\d{1,3})(?:\s*(y|yr|yrs|year|years|m|mo|mon|month|months|d|day|days)\b\.?)?/.exec(text);
  if (!match) return undefined;
  const amount = Number(match[1]);
  const unit = match[2] ?? "y";
  if (!unit.startsWith("y")) return "0-9";
  if (amount > 120) return undefined;
  const low = Math.floor(amount / 10) * 10;
  return `${low}-${low + 9}`;
}

/**
 * Derives the patient's age band from the printed age (BR3.10; BR1.7). The age is sealed in the
 * page readings; this is one of the two places allowed to open it (security-design.md section 3).
 * The opened text lives only inside this function: only the band leaves it, and nothing is logged.
 * Pages are tried in the order given (the primary bill first); an age read below the numbers line
 * is not used, so the band is left absent rather than guessed.
 */
export async function deriveAgeBand(
  ring: KeyRing,
  sessionId: SessionId,
  pages: readonly PageInBuild[],
  settings: AnalysisSettings,
): Promise<Result<string | undefined>> {
  for (const page of pages) {
    for (const value of page.record.headerFields) {
      if (!("sealed" in value) || value.field !== "patientAge") continue;
      if (value.confidence < settings.lowConfidenceNumbers) continue;
      const opened = await openSealed(ring, sessionId, "patientAge", value.sealed);
      if (!opened.ok) continue; // a value that does not open is not used (key no longer held)
      const band = ageBandOf(opened.value);
      if (band) return ok(band);
    }
  }
  return ok(undefined);
}

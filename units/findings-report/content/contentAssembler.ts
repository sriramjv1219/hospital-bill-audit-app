import "@/units/findings-report/boundary";
import type { Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import type { GeneratedLetter, ReportContent } from "@/contracts/types/shapes";
import { ReportContent as ReportContentSchema } from "@/contracts/server/schemas/reportContent";
import { fail, ok } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import { readCurrent } from "@/units/findings-report/content/readCurrent";
import { buildLetter } from "@/units/findings-report/letters/letterGenerator";
import { assembleContent } from "@/units/findings-report/report/assemble";
import { letterOffers } from "@/units/findings-report/report/ranking";
import type { ReportStore } from "@/units/findings-report/store/reportStore";

/*
 * The ContentAssembler (W4; BR8.3 to BR8.8, BR9, BR11, BR13.3; R-08). It builds `ReportContent`
 * on every call from the served revision, the marks held now and the audience given with the
 * call; nothing is cached and the audience is never written anywhere (BR11.4). The dispute pack's
 * letters are generated for the same call and returned only (BR11.3, ADR-007).
 */

/** What a content read is given (C11 `reportContent`). */
export interface ContentRequest {
  readonly sessionId: SessionId;
  readonly audience: { readonly patientDeceased: boolean };
  readonly includeDisputePack: boolean;
}

/** Builds the report content of the served revision (W4). */
export async function readReportContent(
  store: ReportStore,
  input: ContentRequest,
  now: () => string = () => new Date().toISOString(),
): Promise<Result<ReportContent>> {
  const started = Date.now();
  const current = await readCurrent(store, input.sessionId);
  if (!current.ok) {
    log("report-content-failed", { code: current.error.code });
    return current;
  }
  const { header, data, marks } = current.value;
  const patientDeceased = input.audience.patientDeceased;
  let disputeLetters: GeneratedLetter[] | undefined;
  if (input.includeDisputePack && header.purpose === "full") {
    disputeLetters = [];
    for (const letterType of letterOffers(data.findings, data.details.billStage, marks)) {
      const letter = buildLetter({
        data,
        purpose: header.purpose,
        marks,
        letterType,
        patientDeceased,
        now: now(),
      });
      if (!letter.ok) {
        log("report-content-failed", { code: letter.error.code });
        return letter;
      }
      disputeLetters.push(letter.value);
    }
  }
  const content = assembleContent({
    reportId: header.reportId,
    revision: header.revision,
    ruleLibraryVersion: header.ruleLibraryVersion,
    referenceDataVersions: header.referenceDataVersions,
    head: data.head,
    findings: data.findings,
    evidence: data.evidence,
    details: data.details,
    marks,
    patientDeceased,
    ...(disputeLetters ? { disputeLetters } : {}),
  });
  // The served shape is checked before it leaves the unit (NFR7.2).
  const parsed = ReportContentSchema.safeParse(content);
  if (!parsed.success) {
    log("report-content-failed", { code: "INTERNAL" });
    return fail("INTERNAL", "the report content does not match its shape");
  }
  log("report-content-served", { durationMs: Date.now() - started, runPurpose: header.purpose });
  return ok(content);
}

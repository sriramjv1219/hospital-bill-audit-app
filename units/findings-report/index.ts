// The findings-report unit (U6): the C11 facade, the FindingClassifier (CN-22, CN-IF2) and the
// label registration of its log values (CN-23). Server only; `checkWording/` is the browser-safe
// part family-ui bundles directly.
import "./boundary";
import type { FindingClassifier } from "@/contracts/types/interfaces/units";
import { findingClassifier } from "@/units/findings-report/classifier/findingClassifier";
import {
  FindingsReportUnit,
  type FindingsReportDeps,
} from "@/units/findings-report/facade/findingsReportUnit";

/** Builds the findings-report unit over its store and the rules-access timelines (C11). */
export function createFindingsReport(deps: FindingsReportDeps): FindingsReportUnit {
  return new FindingsReportUnit(deps);
}

/** The finding classifier the accuracy runner scores, with no wording, session or store (CN-22). */
export function createFindingClassifier(): FindingClassifier {
  return findingClassifier;
}

export { FindingsReportUnit, type FindingsReportDeps };
export { InMemoryReportStore } from "@/units/findings-report/store/inMemoryReportStore";
export { registerFindingsReportLabels } from "@/units/findings-report/telemetry/labels";

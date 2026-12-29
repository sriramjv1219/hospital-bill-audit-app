import "@/units/findings-report/boundary";
import type { ReportContent, RuleSnapshot } from "@/contracts/types/shapes";
import type { NOT_RUN_REASONS } from "@/contracts/server/schemas/reportContent";
import type { CheckStatus } from "@/units/findings-report/build/findingBuilder";
import { NOT_RUN_LABELS, TEXT } from "@/units/findings-report/wording/labels";
import { profileFor } from "@/units/findings-report/wording/profiles";

/*
 * The checks part (BR8.7, BR8.9): live checks that ran, by plain name with the check ID after it,
 * and the checks that did not run grouped by plain reason. A check that ran and also has results
 * waiting for the family's confirmation is listed under performed and under "waiting for your
 * confirmation" (CN-FU7). A withheld check is under "Something
 * went wrong", never performed. A live check with no outcome (a partial run) is under "Something
 * went wrong" too. Off checks are not listed.
 */

type NotRunReason = (typeof NOT_RUN_REASONS)[number];
type ChecksPart = ReportContent["checks"];

/** The plain reason of a could-not-run reason (BR8.7). */
export function plainReason(reason: CheckStatus["reasonNotRun"]): NotRunReason {
  switch (reason) {
    case "missing-document":
      return "needs-a-document";
    case "awaiting-confirmation":
      return "waiting-for-confirmation";
    case "missing-data":
    case "page-unreadable":
      return "needs-more-details";
    case "no-reference-data":
    case "units-not-comparable":
      return "could-not-compare";
    case "not-applicable-at-stage":
      return "not-at-this-stage";
    default:
      return "something-went-wrong";
  }
}

const REASON_ORDER = Object.keys(NOT_RUN_LABELS) as NotRunReason[];

/** The check's plain name; a check with no profile is named by its ID only in the ID slot. */
function nameOf(checkId: string): string {
  return profileFor(checkId)?.plainName ?? "A check";
}

/** Builds the checks part from the snapshot and what became of each outcome (BR8.7). */
export function buildChecksPart(
  snapshot: RuleSnapshot,
  statuses: readonly CheckStatus[],
): ChecksPart {
  const byCheck = new Map(statuses.map((s) => [s.checkId as string, s]));
  const performed: string[] = [];
  const groups = new Map<NotRunReason, ChecksPart["notRun"][number]["checks"]>();
  const add = (reason: NotRunReason, entry: ChecksPart["notRun"][number]["checks"][number]) => {
    groups.set(reason, [...(groups.get(reason) ?? []), entry]);
  };
  for (const setting of snapshot.checks) {
    if (setting.state === "off") continue;
    const id = setting.checkId as string;
    const name = nameOf(id);
    const status = byCheck.get(id);
    if (setting.state === "shadow" || status?.status === "shadow") {
      add("still-being-tested", { plainName: name, checkIdText: id });
    } else if (!status) {
      add("something-went-wrong", { plainName: name, checkIdText: id });
    } else if (status.status === "withheld") {
      add("something-went-wrong", { plainName: TEXT.withheldCheck(name), checkIdText: id });
    } else if (status.status === "not-run") {
      const reason = plainReason(status.reasonNotRun);
      add(reason, {
        plainName: name,
        checkIdText: id,
        ...(reason === "needs-a-document" && status.missingInput
          ? { documentType: status.missingInput }
          : {}),
      });
    } else {
      performed.push(TEXT.performed(name, id));
      // Some of its results wait for the family's confirmation (CN-FU7): listed under both.
      if (status.awaitingConfirmation) {
        add("waiting-for-confirmation", { plainName: name, checkIdText: id });
      }
    }
  }
  return {
    state: "ready",
    performed,
    notRun: REASON_ORDER.filter((r) => groups.has(r)).map((reason) => ({
      reason,
      label: NOT_RUN_LABELS[reason],
      checks: groups.get(reason)!,
    })),
  };
}

/** The checks part of a first-look revision: still checking, with empty lists (BR8.5). */
export function stillCheckingChecks(): ChecksPart {
  return { state: "still-checking", performed: [], notRun: [] };
}

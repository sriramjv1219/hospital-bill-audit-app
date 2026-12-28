/**
 * session-privacy's alert evaluator (code-generation Steps 45 and 46; infrastructure-design
 * monitoring-design.md, Alerts; Infrastructure Design R-10; NFR18.1 to NFR18.4). The evaluator is
 * shared in `scripts/lib/check-alerts.ts`; this file names session-privacy's committed definitions,
 * `monitoring/alerts/session-privacy.yml`, with the unit name `session-privacy` and the ids (a) to
 * (l): five rules the logging service evaluates and seven alerts the unit raises.
 *
 * Usage: `npx tsx scripts/session-privacy/check-alerts.ts` checks the committed definitions and
 * prints their ids; `--stream <stream.json> [--rules <file>]` prints each alert's fire and clear
 * times for a synthetic stream.
 */
import {
  checkAlertsWith,
  loadUnitDefinitions,
  parseUnitDefinitions,
  runIfMain,
  type AlertDefinition,
  type DefinitionsShape,
} from "@/scripts/lib/check-alerts";

export {
  evaluate,
  type AlertDefinition,
  type Evaluation,
  type StreamItem,
} from "@/scripts/lib/check-alerts";

/** The committed definitions file. */
export const SESSION_ALERT_DEFINITIONS = "monitoring/alerts/session-privacy.yml";

/** session-privacy's file: its unit name and the ids (a) to (l). */
export const SESSION_ALERTS: DefinitionsShape = {
  unit: "session-privacy",
  idPattern: /^[a-l]$/,
};

/** Parses the definitions text, refusing anything off the shape. */
export function parseSessionDefinitions(text: string): AlertDefinition[] {
  return parseUnitDefinitions(text, SESSION_ALERTS);
}

/** Reads and parses the committed definitions. */
export function loadSessionDefinitions(
  file = SESSION_ALERT_DEFINITIONS,
): Promise<AlertDefinition[]> {
  return loadUnitDefinitions(file, SESSION_ALERTS);
}

/**
 * The command: with `--stream`, each alert's fire and clear times as ISO instants; without it, the
 * committed (or `--rules`) definitions are checked against their shape and their ids printed.
 */
export async function checkSessionAlertsCommand(args: readonly string[]): Promise<string> {
  const load = (file?: string) => loadSessionDefinitions(file ?? SESSION_ALERT_DEFINITIONS);
  if (args.includes("--stream")) return checkAlertsWith(args, load);
  const at = args.indexOf("--rules");
  const rules = await load(at >= 0 ? args[at + 1] : undefined);
  return `session-privacy alert definitions valid: ${rules.map((r) => r.id).join(", ")}`;
}

runIfMain(/session-privacy\/check-alerts\.ts$/, checkSessionAlertsCommand);

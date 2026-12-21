/**
 * document-intake's alert evaluator (code-generation Steps 60 and 61; infrastructure-design
 * monitoring-design.md, Alerts (a) to (l); NFR18.1 to NFR18.3). The evaluator is shared with
 * test-set-quality in `scripts/lib/check-alerts.ts` (Q6); this file names document-intake's
 * committed definitions, `monitoring/alerts/document-intake.yml`, with the unit name
 * `document-intake` and the ids (a) to (l).
 *
 * Usage: `npx tsx scripts/document-intake/check-alerts.ts --stream <stream.json>
 * [--rules monitoring/alerts/document-intake.yml]`.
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
export const INTAKE_ALERT_DEFINITIONS = "monitoring/alerts/document-intake.yml";

/** document-intake's file: its unit name and the ids (a) to (l). */
export const INTAKE_ALERTS: DefinitionsShape = { unit: "document-intake", idPattern: /^[a-l]$/ };

/** Parses the definitions text, refusing anything off the shape. */
export function parseIntakeDefinitions(text: string): AlertDefinition[] {
  return parseUnitDefinitions(text, INTAKE_ALERTS);
}

/** Reads and parses the committed definitions. */
export function loadIntakeDefinitions(file = INTAKE_ALERT_DEFINITIONS): Promise<AlertDefinition[]> {
  return loadUnitDefinitions(file, INTAKE_ALERTS);
}

/** The command: prints each alert's fire and clear times as ISO instants. */
export function checkIntakeAlertsCommand(args: readonly string[]): Promise<string> {
  return checkAlertsWith(args, (file) => loadIntakeDefinitions(file ?? INTAKE_ALERT_DEFINITIONS));
}

runIfMain(/document-intake\/check-alerts\.ts$/, checkIntakeAlertsCommand);

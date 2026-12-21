/**
 * test-set-quality's alert evaluator (code-generation Step 55; monitoring-design.md, Alerts (a) to
 * (l); NFR18.1 to NFR18.3, NFR13.1). The evaluator itself moved to `scripts/lib/check-alerts.ts`,
 * shared with document-intake (document-intake code-generation Step 60, Q6); this file keeps
 * test-set-quality's names and defaults: its committed definitions, `monitoring/alerts/
 * test-set-quality.yml`, with the unit name `test-set-quality` and the ids (a) to (l).
 *
 * Usage: `npx tsx scripts/test-set-quality/check-alerts.ts --stream <stream.json>
 * [--rules monitoring/alerts/test-set-quality.yml]`. The stream file is
 * `{ "from": <ISO>, "to": <ISO>, "items": [{ "at": <ISO>, "name": ..., "fields": {...} }] }`.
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
  AlertCondition,
  AlertDefinition,
  evaluate,
  type Episode,
  type Evaluation,
  type StreamItem,
} from "@/scripts/lib/check-alerts";

/** The committed definitions file. */
export const ALERT_DEFINITIONS = "monitoring/alerts/test-set-quality.yml";

/** test-set-quality's file: its unit name and the ids (a) to (l). */
export const TEST_SET_ALERTS: DefinitionsShape = { unit: "test-set-quality", idPattern: /^[a-l]$/ };

/** Parses the definitions text (JSON-compatible YAML), refusing anything off the shape. */
export function parseDefinitions(text: string): AlertDefinition[] {
  return parseUnitDefinitions(text, TEST_SET_ALERTS);
}

/** Reads and parses the committed definitions. */
export async function loadDefinitions(file = ALERT_DEFINITIONS): Promise<AlertDefinition[]> {
  return loadUnitDefinitions(file, TEST_SET_ALERTS);
}

/** The command: prints each alert's fire and clear times as ISO instants. */
export function checkAlertsCommand(args: readonly string[]): Promise<string> {
  return checkAlertsWith(args, (file) => loadDefinitions(file ?? ALERT_DEFINITIONS));
}

runIfMain(/test-set-quality\/check-alerts\.ts$/, checkAlertsCommand);

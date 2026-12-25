/**
 * case-processing's alert evaluator (code-generation Steps 47 and 48; infrastructure-design
 * monitoring-design.md, Alerts; NFR18.1 to NFR18.3). The evaluator is shared with test-set-quality
 * and document-intake in `scripts/lib/check-alerts.ts`; this file names case-processing's committed
 * definitions, `monitoring/alerts/case-processing.yml`, with the unit name `case-processing` and
 * the ids (a) to (m), the thirteen alerts.
 *
 * Usage: `npx tsx scripts/case-processing/check-alerts.ts` checks the committed definitions and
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
export const PROCESSING_ALERT_DEFINITIONS = "monitoring/alerts/case-processing.yml";

/** case-processing's file: its unit name and the ids (a) to (m). */
export const PROCESSING_ALERTS: DefinitionsShape = {
  unit: "case-processing",
  idPattern: /^[a-m]$/,
};

/** Parses the definitions text, refusing anything off the shape. */
export function parseProcessingDefinitions(text: string): AlertDefinition[] {
  return parseUnitDefinitions(text, PROCESSING_ALERTS);
}

/** Reads and parses the committed definitions. */
export function loadProcessingDefinitions(
  file = PROCESSING_ALERT_DEFINITIONS,
): Promise<AlertDefinition[]> {
  return loadUnitDefinitions(file, PROCESSING_ALERTS);
}

/**
 * The command: with `--stream`, each alert's fire and clear times as ISO instants; without it, the
 * committed (or `--rules`) definitions are checked against their shape and their ids printed.
 */
export async function checkProcessingAlertsCommand(args: readonly string[]): Promise<string> {
  const load = (file?: string) => loadProcessingDefinitions(file ?? PROCESSING_ALERT_DEFINITIONS);
  if (args.includes("--stream")) return checkAlertsWith(args, load);
  const at = args.indexOf("--rules");
  const rules = await load(at >= 0 ? args[at + 1] : undefined);
  return `case-processing alert definitions valid: ${rules.map((r) => r.id).join(", ")}`;
}

runIfMain(/case-processing\/check-alerts\.ts$/, checkProcessingAlertsCommand);

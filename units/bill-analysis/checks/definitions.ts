import "server-only";
import type { CheckCode } from "@/units/bill-analysis/checks/checkIds";
import {
  CheckDefinitionInCode,
  type CheckDefinitionInCode as Definition,
} from "@/units/bill-analysis/model/checks";

/*
 * The 33 checks this unit builds (entities.md CheckDefinitionInCode; Functional Design Q8 A):
 * 18 launch checks, 8 document checks given as guidance and 7 shadow checks. The wave is the
 * design's; whether a check runs, and as live or shadow, is read from the snapshot only (BR6.1,
 * BR6.3, ADR-006). Class and confidence are the check's own; `per-result` checks decide per
 * result as their rules say (DUP-01, PKG-01).
 */

type Row = [
  code: CheckCode,
  family: Definition["family"],
  wave: Definition["wave"],
  inputs: string[],
  suggestedClass: Definition["suggestedClass"],
  confidence: Definition["confidence"],
  rules: string[],
];

const ROWS: Row[] = [
  ["CAL-01", "CAL", "launch", ["itemised-bill"], "likely-error", "high", ["BR7.1"]],
  ["CAL-02", "CAL", "launch", ["itemised-bill"], "likely-error", "high", ["BR7.2", "BR3.8"]],
  ["CAL-03", "CAL", "launch", ["bill"], "likely-error", "high", ["BR7.3", "BR3.8"]],
  ["CAL-04", "CAL", "launch", ["bill"], "likely-error", "high", ["BR7.4"]],
  ["CAL-06", "CAL", "launch", ["bill", "payment-receipt"], "likely-error", "high", ["BR7.5"]],
  ["CAL-07", "CAL", "launch", ["bill"], "likely-error", "high", ["BR7.6"]],
  ["DUP-01", "DUP", "launch", ["itemised-bill"], "per-result", "per-result", ["BR8.1"]],
  [
    "DUP-03",
    "DUP",
    "shadow",
    ["itemised-bill", "discharge-summary"],
    "worth-asking",
    "medium",
    ["BR8.4"],
  ],
  ["DUP-04", "DUP", "shadow", ["itemised-bill"], "worth-asking", "medium", ["BR8.5"]],
  [
    "DUP-05",
    "DUP",
    "shadow",
    ["package-line", "itemised-bill"],
    "worth-asking",
    "medium",
    ["BR8.6"],
  ],
  [
    "DUP-06",
    "DUP",
    "launch",
    ["itemised-bill", "pharmacy-bill"],
    "likely-error",
    "high",
    ["BR8.2"],
  ],
  ["DUP-07", "DUP", "launch", ["final-bill", "interim-bill"], "likely-error", "high", ["BR8.3"]],
  [
    "LOS-01",
    "LOS",
    "launch",
    ["itemised-bill", "admission-date", "discharge-date"],
    "likely-error",
    "high",
    ["BR9.1", "BR9.2"],
  ],
  [
    "LOS-03",
    "LOS",
    "launch",
    ["itemised-bill", "admission-date"],
    "likely-error",
    "high",
    ["BR9.3"],
  ],
  ["RM-02", "RM", "launch", ["itemised-bill"], "likely-error", "high", ["BR10.1"]],
  [
    "RX-01",
    "RX",
    "launch",
    ["pharmacy-lines-with-mrp"],
    "likely-error",
    "high",
    ["BR11.1", "BR11.2"],
  ],
  [
    "RX-02",
    "RX",
    "launch",
    ["pharmacy-lines", "nppa-ceiling-list"],
    "likely-error",
    "high",
    ["BR11.3"],
  ],
  ["RX-03", "RX", "launch", ["pharmacy-lines"], "likely-error", "high", ["BR11.4"]],
  [
    "CON-03",
    "CON",
    "shadow",
    ["consumable-lines", "days-of-stay", "typical-consumable-quantities"],
    "worth-asking",
    "low",
    ["BR15.2"],
  ],
  [
    "CON-04",
    "CON",
    "launch",
    ["consumable-lines-with-mrp"],
    "likely-error",
    "high",
    ["BR12.1", "BR11.1"],
  ],
  [
    "IMP-02",
    "IMP",
    "launch",
    ["implant-lines", "implant-invoice-or-sticker", "nppa-device-cap-list"],
    "likely-error",
    "high",
    ["BR12.2"],
  ],
  [
    "PKG-01",
    "PKG",
    "launch",
    ["package-line", "package-letter-or-estimate"],
    "per-result",
    "per-result",
    ["BR13.1", "BR13.2", "BR13.3"],
  ],
  [
    "PKG-02",
    "PKG",
    "shadow",
    ["package-terms-inclusions", "itemised-bill"],
    "worth-asking",
    "medium",
    ["BR13.4", "BR13.3"],
  ],
  [
    "PKG-03",
    "PKG",
    "shadow",
    ["package-terms-days", "admission-date", "discharge-date"],
    "worth-asking",
    "medium",
    ["BR13.5", "BR13.3"],
  ],
  ["DOC-01", "DOC", "guidance", ["bill"], "explained", "high", ["BR14.1", "BR14.2"]],
  ["DOC-02", "DOC", "guidance", ["bill"], "explained", "high", ["BR14.1", "BR14.3"]],
  [
    "DOC-03",
    "DOC",
    "guidance",
    ["bill", "discharge-summary"],
    "worth-asking",
    "medium",
    ["BR14.1", "BR14.4", "BR5.3"],
  ],
  [
    "DOC-04",
    "DOC",
    "guidance",
    ["bill", "discharge-summary"],
    "worth-asking",
    "medium",
    ["BR14.1", "BR14.4", "BR5.4"],
  ],
  ["DOC-05", "DOC", "guidance", ["implant-lines"], "explained", "high", ["BR14.1", "BR14.5"]],
  ["DOC-06", "DOC", "guidance", ["pharmacy-lines"], "explained", "high", ["BR14.1", "BR14.6"]],
  ["DOC-07", "DOC", "guidance", ["discharge-summary"], "explained", "high", ["BR14.1", "BR14.7"]],
  [
    "DOC-08",
    "DOC",
    "guidance",
    ["bill", "payment-receipt"],
    "worth-asking",
    "medium",
    ["BR14.1", "BR14.8"],
  ],
  [
    "CLN-01",
    "CLN",
    "shadow",
    ["itemised-bill", "patient-age-band-or-gender", "item-profile-restrictions"],
    "worth-asking",
    "low",
    ["BR15.1"],
  ],
];

function build(): readonly Definition[] {
  const defs = ROWS.map(([checkId, family, wave, inputs, suggestedClass, confidence, rules]) =>
    CheckDefinitionInCode.parse({
      checkId,
      family,
      wave,
      inputs,
      suggestedClass,
      confidence,
      rules,
    }),
  );
  // Code-point order, not locale order, so every machine sorts the same way (BR6.11).
  return Object.freeze(defs.sort((a, b) => (a.checkId < b.checkId ? -1 : 1)));
}

/** The 33 definitions, sorted by check ID (the order every run uses, BR6.11). */
export const CHECK_DEFINITIONS: readonly Definition[] = build();

/** The definition of a check. */
export function definitionOf(code: CheckCode): Definition {
  const found = CHECK_DEFINITIONS.find((d) => d.checkId === code);
  if (!found) throw new Error("unknown check code");
  return found;
}

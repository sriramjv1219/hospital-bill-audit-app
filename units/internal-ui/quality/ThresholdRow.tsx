import { tf } from "@/text/catalogue";

/*
 * One row of the promotion gate (internal-ui frontend-components ThresholdRow; W17 step 2; BR5.1;
 * code-generation Step 27): the label, then ✓ or ✗ in text with the value and what is needed; a ✗
 * reads as its shortfall, "✗ 9 (needs 10)". Colour never carries the result alone (WCAG 1.4.1).
 */

/** The row's text: "✓ 12 (needs 10)" or "✗ 9 (needs 10)". */
export function thresholdText(value: string, needed: string, pass: boolean): string {
  return pass
    ? tf("internal.promote.pass", {
        value: `${value} (${tf("internal.promote.needs", { needed })})`,
      })
    : tf("internal.promote.fail", { value, needed });
}

export function ThresholdRow({
  label,
  value,
  needed,
  pass,
}: {
  readonly label: string;
  readonly value: string;
  readonly needed: string;
  readonly pass: boolean;
}) {
  return (
    <div className="contents" data-testid="threshold-row" data-pass={pass ? "yes" : "no"}>
      <dt className="font-medium">{label}</dt>
      <dd>{thresholdText(value, needed, pass)}</dd>
    </div>
  );
}

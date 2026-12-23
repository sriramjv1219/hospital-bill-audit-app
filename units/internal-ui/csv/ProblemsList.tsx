import type { ProblemLine } from "@/units/internal-ui/csv/checkRows";
import { t } from "@/text/catalogue";

/*
 * Refused rows by line and column (internal-ui frontend-components ProblemsList; BR3.5, BR6.2;
 * code-generation Step 22). At most 100 lines are listed; when there are more, a closing line says
 * only the first 100 are shown.
 */
export function ProblemsList({
  lines,
  more,
}: {
  readonly lines: readonly ProblemLine[];
  readonly more: boolean;
}) {
  if (lines.length === 0) return null;
  return (
    <div role="alert" className="flex flex-col gap-2" data-testid="csv-problems">
      <ul className="list-disc pl-6">
        {lines.map((line, index) => (
          <li key={`${line.line}-${index}`}>{line.text}</li>
        ))}
      </ul>
      {more ? <p data-testid="csv-first-100">{t("internal.csv.first-100")}</p> : null}
    </div>
  );
}

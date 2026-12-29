// The step indicator (BR10.6; frontend-components section 3): a native ordered list labelled
// "Progress", the current step marked `aria-current="step"` and read as "Step 2 of 3: Review,
// current step".
import { t, tf } from "@/text/catalogue";

/** The three steps of the journey. */
export const STEPS = ["upload", "review", "report"] as const;
/** One step. */
export type Step = (typeof STEPS)[number];

const LABEL = {
  upload: "family.steps.upload",
  review: "family.steps.review",
  report: "family.steps.report",
} as const;

/** The step indicator with `current` marked. */
export function ProgressSteps({ current }: { readonly current: Step }) {
  const at = STEPS.indexOf(current);
  return (
    <ol
      aria-label={t("family.steps.label")}
      className="flex gap-2 text-sm"
      data-testid="shell-steps"
    >
      {STEPS.map((step, i) => {
        const name = t(LABEL[step]);
        const isCurrent = i === at;
        return (
          <li
            key={step}
            aria-current={isCurrent ? "step" : undefined}
            className={isCurrent ? "font-semibold text-primary" : "text-muted-foreground"}
            data-testid={`shell-step-${step}`}
          >
            <span aria-hidden="true">{name}</span>
            <span className="sr-only">
              {tf("family.steps.position", { current: i + 1, total: STEPS.length, name })}
              {isCurrent
                ? `, ${t("family.steps.current")}`
                : i < at
                  ? `, ${t("family.steps.done")}`
                  : ""}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

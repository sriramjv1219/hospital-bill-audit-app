import type { HTMLAttributes } from "react";
import { cn } from "@/components/ui/cn";

/*
 * Badge (shadcn/ui, copied and trimmed; internal-ui code-generation Step 16): a state label in text,
 * never colour alone (WCAG 1.4.1). Neutral by default; `danger` only for a failed or refused state.
 */
export type BadgeTone = "neutral" | "positive" | "danger";

const TONES: Readonly<Record<BadgeTone, string>> = {
  neutral: "border-border-input text-foreground",
  positive: "border-primary text-primary",
  danger: "border-destructive text-destructive",
};

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  readonly tone?: BadgeTone;
}

export function Badge({ tone = "neutral", className, ...rest }: BadgeProps) {
  return (
    <span
      data-slot="badge"
      className={cn(
        "inline-flex items-center rounded-md border px-2 py-0.5 text-sm font-medium",
        TONES[tone],
        className,
      )}
      {...rest}
    />
  );
}

import type { ButtonHTMLAttributes } from "react";
import { cn } from "@/components/ui/cn";

/*
 * Button (shadcn/ui, copied and trimmed; internal-ui code-generation Step 16). At least 44 x 44 px
 * (WCAG 2.5.8 and the design-system mapping); `type="button"` unless a form submit is asked for.
 * The deep-teal primary stays apart from the finding-class colours; red is for destructive only.
 */
export type ButtonVariant = "primary" | "secondary" | "destructive" | "link";

const VARIANTS: Readonly<Record<ButtonVariant, string>> = {
  primary: "bg-primary text-primary-foreground hover:opacity-90",
  secondary: "border border-border-input bg-background text-foreground hover:bg-page",
  destructive: "bg-destructive text-white hover:opacity-90",
  link: "text-primary underline underline-offset-4",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  readonly variant?: ButtonVariant;
}

export function Button({ variant = "primary", className, type, ...rest }: ButtonProps) {
  return (
    <button
      type={type ?? "button"}
      data-slot="button"
      className={cn(
        "inline-flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-lg px-4 py-2.5 font-semibold disabled:cursor-not-allowed disabled:opacity-60",
        VARIANTS[variant],
        className,
      )}
      {...rest}
    />
  );
}

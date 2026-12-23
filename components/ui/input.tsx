import type { InputHTMLAttributes } from "react";
import { cn } from "@/components/ui/cn";

/*
 * Text input (shadcn/ui, copied and trimmed; internal-ui code-generation Step 16): 44 px tall, a
 * visible border, `aria-invalid` drawn in the error colour. Never autocompletes staff fields.
 */
export function Input({ className, ...rest }: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      data-slot="input"
      autoComplete="off"
      className={cn(
        "min-h-11 w-full rounded-lg border border-border-input bg-background px-3 py-2 text-foreground aria-invalid:border-destructive",
        className,
      )}
      {...rest}
    />
  );
}

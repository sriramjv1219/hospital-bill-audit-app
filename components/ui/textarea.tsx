import type { TextareaHTMLAttributes } from "react";
import { cn } from "@/components/ui/cn";

/* Textarea (shadcn/ui, copied and trimmed; internal-ui code-generation Step 16). */
export function Textarea({ className, ...rest }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(
        "min-h-24 w-full rounded-lg border border-border-input bg-background px-3 py-2 text-foreground aria-invalid:border-destructive",
        className,
      )}
      {...rest}
    />
  );
}

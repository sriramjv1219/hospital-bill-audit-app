import type { LabelHTMLAttributes } from "react";
import { cn } from "@/components/ui/cn";

/* Label (shadcn/ui, copied and trimmed; internal-ui code-generation Step 16): a native label. */
export function Label({ className, ...rest }: LabelHTMLAttributes<HTMLLabelElement>) {
  return <label data-slot="label" className={cn("font-medium", className)} {...rest} />;
}

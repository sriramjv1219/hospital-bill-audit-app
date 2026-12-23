import type { HTMLAttributes } from "react";
import { cn } from "@/components/ui/cn";

/* Card (shadcn/ui, copied and trimmed; internal-ui code-generation Step 16). */
export function Card({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      data-slot="card"
      className={cn("rounded-lg border border-border-input/40 bg-background p-4", className)}
      {...rest}
    />
  );
}

export function CardTitle({ className, ...rest }: HTMLAttributes<HTMLHeadingElement>) {
  return <h2 data-slot="card-title" className={cn("text-lg font-semibold", className)} {...rest} />;
}

export function CardContent({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return <div data-slot="card-content" className={cn("mt-2", className)} {...rest} />;
}

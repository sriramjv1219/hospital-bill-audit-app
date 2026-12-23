import type { HTMLAttributes, TdHTMLAttributes, ThHTMLAttributes } from "react";
import { cn } from "@/components/ui/cn";

/*
 * Table parts (shadcn/ui, copied and trimmed; internal-ui code-generation Step 16): a native table
 * in a horizontally scrolling region that keyboard users can reach, with a caption for its name.
 */
export function Table({ className, ...rest }: HTMLAttributes<HTMLTableElement>) {
  return (
    <div data-slot="table-container" className="w-full overflow-x-auto wrap-normal" tabIndex={0}>
      <table data-slot="table" className={cn("w-full text-left text-sm", className)} {...rest} />
    </div>
  );
}

export function TableCaption({ className, ...rest }: HTMLAttributes<HTMLTableCaptionElement>) {
  return <caption className={cn("mb-2 text-left font-semibold", className)} {...rest} />;
}

export function TableHeader(props: HTMLAttributes<HTMLTableSectionElement>) {
  return <thead data-slot="table-header" {...props} />;
}

export function TableBody(props: HTMLAttributes<HTMLTableSectionElement>) {
  return <tbody data-slot="table-body" {...props} />;
}

export function TableRow({ className, ...rest }: HTMLAttributes<HTMLTableRowElement>) {
  return (
    <tr
      data-slot="table-row"
      className={cn("border-b border-border-input/40", className)}
      {...rest}
    />
  );
}

export function TableHead({ className, scope, ...rest }: ThHTMLAttributes<HTMLTableCellElement>) {
  return (
    <th
      data-slot="table-head"
      scope={scope ?? "col"}
      className={cn("px-3 py-2 font-semibold", className)}
      {...rest}
    />
  );
}

export function TableCell({ className, ...rest }: TdHTMLAttributes<HTMLTableCellElement>) {
  return <td data-slot="table-cell" className={cn("px-3 py-2 align-top", className)} {...rest} />;
}

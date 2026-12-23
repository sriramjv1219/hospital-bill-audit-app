"use client";

import * as AlertDialogPrimitive from "@radix-ui/react-alert-dialog";
import type { ComponentProps, ReactNode } from "react";
import { cn } from "@/components/ui/cn";

/*
 * Alert dialog (shadcn/ui over @radix-ui/react-alert-dialog, copied and trimmed; internal-ui
 * code-generation Step 16): a confirmation that needs an answer. Focus starts on Cancel, Escape
 * cancels, and focus returns to the trigger. The scroll lock's `<style>` gets the nonce through
 * `NonceProvider` (Q1).
 */
export const AlertDialog = AlertDialogPrimitive.Root;
export const AlertDialogTrigger = AlertDialogPrimitive.Trigger;

export function AlertDialogContent({
  className,
  children,
  ...rest
}: ComponentProps<typeof AlertDialogPrimitive.Content> & { readonly children: ReactNode }) {
  return (
    <AlertDialogPrimitive.Portal>
      <AlertDialogPrimitive.Overlay
        data-slot="alert-dialog-overlay"
        className="fixed inset-0 bg-black/50"
      />
      <AlertDialogPrimitive.Content
        data-slot="alert-dialog-content"
        className={cn(
          "fixed left-1/2 top-1/2 w-[min(90vw,32rem)] -translate-x-1/2 -translate-y-1/2 rounded-lg bg-background p-6 shadow-lg",
          className,
        )}
        {...rest}
      >
        {children}
      </AlertDialogPrimitive.Content>
    </AlertDialogPrimitive.Portal>
  );
}

export const AlertDialogTitle = ({
  className,
  ...rest
}: ComponentProps<typeof AlertDialogPrimitive.Title>) => (
  <AlertDialogPrimitive.Title
    data-slot="alert-dialog-title"
    className={cn("text-lg font-semibold", className)}
    {...rest}
  />
);

export const AlertDialogDescription = ({
  className,
  ...rest
}: ComponentProps<typeof AlertDialogPrimitive.Description>) => (
  <AlertDialogPrimitive.Description
    data-slot="alert-dialog-description"
    className={cn("mt-2 text-muted-foreground", className)}
    {...rest}
  />
);

const ACTION =
  "inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg px-4 py-2.5 font-semibold";

export const AlertDialogCancel = ({
  className,
  ...rest
}: ComponentProps<typeof AlertDialogPrimitive.Cancel>) => (
  <AlertDialogPrimitive.Cancel
    data-slot="alert-dialog-cancel"
    className={cn(ACTION, "border border-border-input bg-background text-foreground", className)}
    {...rest}
  />
);

export const AlertDialogAction = ({
  className,
  destructive,
  ...rest
}: ComponentProps<typeof AlertDialogPrimitive.Action> & { readonly destructive?: boolean }) => (
  <AlertDialogPrimitive.Action
    data-slot="alert-dialog-action"
    className={cn(
      ACTION,
      destructive ? "bg-destructive text-white" : "bg-primary text-primary-foreground",
      className,
    )}
    {...rest}
  />
);

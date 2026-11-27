"use client";

import * as React from "react";
import { Dialog as DialogPrimitive } from "radix-ui";
import { XIcon } from "lucide-react";
import { cn } from "@/lib/utils";

// Side panel built on the shadcn Dialog primitive: a bottom sheet on phones, a right-hand
// panel from md up (Direction C cell inspector).
export const Sheet = DialogPrimitive.Root;
export const SheetTitle = DialogPrimitive.Title;
export const SheetDescription = DialogPrimitive.Description;

export function SheetContent({
  className,
  children,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content>) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/20 data-open:animate-in data-open:fade-in-0" />
      <DialogPrimitive.Content
        className={cn(
          "sheet-max fixed inset-x-0 bottom-0 z-50 flex flex-col gap-3 overflow-y-auto rounded-t-xl bg-panel p-4 pb-8 text-ink outline-none data-open:animate-in data-open:slide-in-from-bottom md:inset-x-auto md:inset-y-0 md:right-0 md:w-sheet md:rounded-none md:data-open:slide-in-from-right",
          className,
        )}
        {...props}
      >
        {children}
        <DialogPrimitive.Close className="absolute top-2 right-2 inline-flex size-11 items-center justify-center rounded-md hover:bg-muted">
          <XIcon className="size-4" />
          <span className="sr-only">Close</span>
        </DialogPrimitive.Close>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}

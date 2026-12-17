"use client";

import { AlertCircleIcon, CameraIcon, ChevronRightIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { MissingItem, RecommendedPhotoGap } from "@/lib/request-completeness";

/** Lists everything still missing before a request can be submitted. */
export function MissingItemsDialog({
  open,
  items,
  onClose,
  onGoTo,
  secondaryAction,
}: {
  open: boolean;
  items: MissingItem[];
  onClose: () => void;
  onGoTo: (item: MissingItem) => void;
  secondaryAction?: { label: string; onClick: () => void };
}) {
  const count = items.length;
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? null : onClose())}>
      {/* Don't hand focus back to the Submit button: the MR is being sent to a field. */}
      <DialogContent onCloseAutoFocus={(event) => event.preventDefault()}>
        <DialogHeader>
          <DialogTitle className="flex items-start gap-2">
            <AlertCircleIcon className="mt-1 size-5 shrink-0 text-destructive" />
            {count === 1
              ? "1 thing is missing before you can submit"
              : `${count} things are missing before you can submit`}
          </DialogTitle>
          <DialogDescription>Tap an item to go straight to it.</DialogDescription>
        </DialogHeader>
        {/* The list scrolls on its own so the buttons below always stay on screen. */}
        <ul className="max-h-[45dvh] divide-y overflow-y-auto rounded-sm border">
          {items.map((item) => (
            <li key={item.key}>
              <button
                type="button"
                onClick={() => onGoTo(item)}
                className="flex min-h-11 w-full items-center justify-between gap-3 px-3 py-2.5 text-left text-sm font-medium hover:bg-muted/50"
              >
                {item.label}
                <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
              </button>
            </li>
          ))}
        </ul>
        <DialogFooter>
          {secondaryAction ? (
            <Button type="button" variant="outline" onClick={secondaryAction.onClick}>
              {secondaryAction.label}
            </Button>
          ) : null}
          <Button type="button" onClick={() => items[0] && onGoTo(items[0])}>
            Fix now
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Soft warning: recommended photos are missing. The MR can still submit, but the final
 * video will use AI-generated visuals for those parts.
 */
export function RecommendedPhotosDialog({
  open,
  gaps,
  onClose,
  onAddPhotos,
  onSubmitAnyway,
  addPhotosLabel = "Add photos",
  submitting = false,
}: {
  open: boolean;
  gaps: RecommendedPhotoGap[];
  onClose: () => void;
  onAddPhotos: () => void;
  onSubmitAnyway: () => void;
  addPhotosLabel?: string;
  submitting?: boolean;
}) {
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? null : onClose())}>
      <DialogContent onCloseAutoFocus={(event) => event.preventDefault()}>
        <DialogHeader>
          <DialogTitle className="flex items-start gap-2">
            <CameraIcon className="mt-1 size-5 shrink-0 text-amber-600" />
            {gaps.length === 1 ? "A recommended photo is missing" : "Some recommended photos are missing"}
          </DialogTitle>
          <DialogDescription>
            Without these, the final video will use AI-generated visuals instead of real photos.
            You can still submit.
          </DialogDescription>
        </DialogHeader>
        <ul className="space-y-1.5 rounded-sm border border-amber-300 bg-amber-50 px-3 py-2.5 text-sm text-amber-950 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-100">
          {gaps.map((gap) => (
            <li key={gap.fieldKey}>• {gap.label}</li>
          ))}
        </ul>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onSubmitAnyway} disabled={submitting}>
            {submitting ? "Submitting..." : "Submit anyway"}
          </Button>
          <Button type="button" onClick={onAddPhotos} disabled={submitting}>
            {addPhotosLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

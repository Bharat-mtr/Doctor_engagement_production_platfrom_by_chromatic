"use client";

import { useEffect, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangleIcon, PencilIcon, SendIcon } from "lucide-react";

import { MissingItemsDialog, RecommendedPhotosDialog } from "@/components/submit-check-dialogs";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { submitDraftAction } from "@/lib/actions";
import type { MissingItem, RecommendedPhotoGap } from "@/lib/request-completeness";
import { capture } from "@/lib/track-client";

const MAX_LISTED = 4;

/**
 * Shown on a draft's page instead of "Production team is working on your request".
 * Says plainly that the draft is not submitted, lists what is missing, and offers Submit now.
 * Right after Save Draft (justSaved), it also pops up a "Saved, but NOT submitted" dialog.
 */
export function DraftSubmitPanel({
  requestId,
  missing,
  justSaved,
}: {
  requestId: string;
  missing: MissingItem[];
  justSaved: boolean;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [savedDialogOpen, setSavedDialogOpen] = useState(justSaved);
  const [missingDialogItems, setMissingDialogItems] = useState<MissingItem[]>([]);
  const [photoGaps, setPhotoGaps] = useState<RecommendedPhotoGap[]>([]);
  const [error, setError] = useState("");

  const editHref = (target?: string) =>
    target ? `/requests/${requestId}/edit?focus=${target}` : `/requests/${requestId}/edit`;

  useEffect(() => {
    if (!justSaved) {
      return;
    }
    capture("draft_saved_popup_shown", { request_id: requestId, missing_count: missing.length });
    // Drop ?saved=1 so a refresh or the back button doesn't show the popup again.
    const url = new URL(window.location.href);
    url.searchParams.delete("saved");
    window.history.replaceState(window.history.state, "", url.pathname + url.search);
    // Only on first load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = (acceptMissingPhotos = false) => {
    setError("");
    capture("draft_submit_now_clicked", { request_id: requestId, accept_missing_photos: acceptMissingPhotos });
    startTransition(async () => {
      try {
        const result = await submitDraftAction(requestId, { acceptMissingPhotos });
        if (result.status === "submitted") {
          setSavedDialogOpen(false);
          setPhotoGaps([]);
          router.push(result.redirectTo);
          router.refresh();
        } else if (result.status === "missing") {
          setSavedDialogOpen(false);
          setMissingDialogItems(result.missing);
        } else if (result.status === "photo_warning") {
          setSavedDialogOpen(false);
          setPhotoGaps(result.gaps);
        } else {
          setError(result.message);
        }
      } catch {
        setError("Couldn't submit. Check your connection and try again.");
      }
    });
  };

  const listed = missing.slice(0, MAX_LISTED);
  const moreCount = missing.length - listed.length;

  return (
    <>
      <div className="space-y-4 rounded-sm border-2 border-amber-400 bg-amber-50 p-4 text-amber-950 md:p-5 dark:border-amber-500/50 dark:bg-amber-500/10 dark:text-amber-100">
        <div className="flex items-start gap-3">
          <AlertTriangleIcon className="mt-0.5 size-5 shrink-0 text-amber-600" />
          <div className="space-y-1">
            <p className="text-base font-semibold">Not submitted yet</p>
            <p className="text-sm leading-6">
              The production team can&apos;t see this request until you submit it.
            </p>
          </div>
        </div>

        {missing.length > 0 ? (
          <div className="rounded-sm border border-amber-300 bg-background/70 px-3 py-2.5 text-sm dark:border-amber-500/40 dark:bg-transparent">
            <p className="font-medium">Still missing before you can submit:</p>
            <ul className="mt-1.5 space-y-1">
              {listed.map((item) => (
                <li key={item.key}>
                  <Link
                    href={editHref(item.target)}
                    className="underline decoration-amber-400 underline-offset-4"
                  >
                    {item.label}
                  </Link>
                </li>
              ))}
              {moreCount > 0 ? <li className="text-amber-900/80">and {moreCount} more</li> : null}
            </ul>
          </div>
        ) : (
          <p className="text-sm font-medium">Everything required is filled in. It&apos;s ready to submit.</p>
        )}

        {error ? <p className="text-sm font-medium text-destructive">{error}</p> : null}

        <div className="flex flex-col gap-2 sm:flex-row">
          <Button type="button" onClick={() => submit()} disabled={isPending} className="sm:flex-1">
            <SendIcon className="size-4" />
            {isPending ? "Checking..." : "Submit now"}
          </Button>
          <Button variant="outline" asChild className="sm:flex-1">
            <Link href={editHref(missing[0]?.target)}>
              <PencilIcon className="size-4" />
              {missing.length > 0 ? "Finish the form" : "Edit draft"}
            </Link>
          </Button>
        </div>
      </div>

      <Dialog open={savedDialogOpen} onOpenChange={setSavedDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-start gap-2">
              <AlertTriangleIcon className="mt-1 size-5 shrink-0 text-amber-600" />
              Draft saved, but NOT submitted
            </DialogTitle>
            <DialogDescription>
              The production team can&apos;t see this request until you submit it.
              {missing.length > 0
                ? ` ${missing.length} ${missing.length === 1 ? "thing is" : "things are"} still missing.`
                : " Everything required is filled in."}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setSavedDialogOpen(false)}>
              I&apos;ll finish later
            </Button>
            <Button type="button" onClick={() => submit()} disabled={isPending}>
              {isPending ? "Checking..." : "Submit now"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <MissingItemsDialog
        open={missingDialogItems.length > 0}
        items={missingDialogItems}
        onClose={() => setMissingDialogItems([])}
        onGoTo={(item) => {
          setMissingDialogItems([]);
          router.push(editHref(item.target));
        }}
      />

      <RecommendedPhotosDialog
        open={photoGaps.length > 0}
        gaps={photoGaps}
        submitting={isPending}
        onClose={() => setPhotoGaps([])}
        onAddPhotos={() => {
          const first = photoGaps[0];
          setPhotoGaps([]);
          router.push(editHref(first?.target));
        }}
        onSubmitAnyway={() => submit(true)}
      />
    </>
  );
}

"use client";

import { useMemo, useRef } from "react";

import { REVISION_SENT_EVENT, useReviewState } from "@/components/review-context";
import { SubmitButton } from "@/components/submit-button";
import {
  sendStoryboardApproval,
  sendStoryboardRevision,
  type StoryboardDecisionResult,
} from "@/lib/actions";
import { StoryboardRevisionSelection } from "@/lib/storyboard";
import { cn } from "@/lib/utils";

interface HeaderActionsProps {
  requestId: string;
  canRequestRevision: boolean;
  /** slides: per-shot feedback; video: timestamped and/or overall comments; comments: thread only. */
  reviewMode: "slides" | "video" | "comments";
  commentCount?: number;
  revisionCount: number;
  maxRevisions: number;
  /** header: compact buttons in the page header. bottom: a "Done reviewing?" box under the feedback. */
  placement?: "header" | "bottom";
}

export function HeaderActions({
  requestId,
  canRequestRevision,
  reviewMode,
  commentCount = 0,
  revisionCount,
  maxRevisions,
  placement = "header",
}: HeaderActionsProps) {
  const review = useReviewState();
  const sending = review?.sending ?? null;
  const sendError = review?.sendError ?? "";
  // Guards against a second tap before React has re-rendered with `sending` set.
  const inFlight = useRef(false);

  const hasSelections = review?.state.hasSelections ?? false;
  const isSlideReview = reviewMode === "slides";
  const isVideoReview = reviewMode === "video";
  const overallComment = review?.state.overallComment ?? "";
  const hasOverallAttachments = review?.state.hasOverallAttachments ?? false;
  const blockingReason = isVideoReview ? (review?.state.blockingReason ?? "") : "";
  // Only feedback written for this storyboard version counts (not comments from earlier rounds).
  const hasVideoFeedback = hasSelections || Boolean(overallComment) || hasOverallAttachments;
  const revisionDisabled =
    !canRequestRevision ||
    (isSlideReview
      ? !hasSelections
      : isVideoReview
        ? !hasVideoFeedback || Boolean(blockingReason)
        : commentCount === 0);
  const sendSelections = (isSlideReview || isVideoReview) && hasSelections;

  const selectionsJson = review?.state.selectionsJson ?? "[]";

  const shotsMarkedCount = useMemo(() => {
    try {
      const selections = JSON.parse(selectionsJson) as StoryboardRevisionSelection[];
      return selections.length;
    } catch {
      return 0;
    }
  }, [selectionsJson]);

  const disabledReason = !canRequestRevision
    ? "Revision limit reached. Only approval is available."
    : isSlideReview
      ? "Add feedback to at least one shot before requesting a revision."
      : isVideoReview
        ? blockingReason ||
          "Save at least one timestamped comment, or save overall feedback, before requesting a revision."
        : "Please add a comment before requesting a revision.";

  const send =
    (kind: "revision" | "approve", action: (formData: FormData) => Promise<StoryboardDecisionResult>) =>
    async (formData: FormData) => {
      if (inFlight.current || sending) {
        return;
      }
      inFlight.current = true;
      review?.setSending(kind);
      review?.setSendError("");
      try {
        const result = await action(formData);
        if (!result.ok) {
          review?.setSendError(result.error);
        } else if (kind === "revision") {
          window.dispatchEvent(new CustomEvent(REVISION_SENT_EVENT, { detail: { requestId } }));
        }
      } catch {
        review?.setSendError("Something went wrong. Please check your connection and try again.");
      } finally {
        inFlight.current = false;
        review?.setSending(null);
      }
    };

  const bottomButtonClass = "h-auto min-h-10 w-full whitespace-normal py-2 text-center sm:w-auto";

  const revisionForm = (label: string, bottom: boolean) =>
    canRequestRevision ? (
      <form action={send("revision", sendStoryboardRevision)} className={bottom ? "w-full sm:w-auto" : undefined}>
        <input type="hidden" name="request_id" value={requestId} />
        {sendSelections && <input type="hidden" name="selections_json" value={selectionsJson} />}
        {isVideoReview && overallComment ? (
          <input type="hidden" name="overall_comment" value={overallComment} />
        ) : null}
        {isVideoReview && hasOverallAttachments ? (
          <input
            type="hidden"
            name="overall_attachments_json"
            value={review?.state.overallAttachmentsJson ?? "[]"}
          />
        ) : null}
        <SubmitButton
          type="submit"
          variant={bottom ? "default" : "outline"}
          size={bottom ? "default" : "sm"}
          className={bottom ? bottomButtonClass : undefined}
          disabled={revisionDisabled || sending !== null}
          title={revisionDisabled ? disabledReason : undefined}
        >
          {sending === "revision" ? "Sending…" : label}
        </SubmitButton>
      </form>
    ) : null;

  const approveForm = (label: string, bottom: boolean) => (
    <form action={send("approve", sendStoryboardApproval)} className={bottom ? "w-full sm:w-auto" : undefined}>
      <input type="hidden" name="request_id" value={requestId} />
      <SubmitButton
        type="submit"
        variant={bottom ? "outline" : "default"}
        size={bottom ? "default" : "sm"}
        className={bottom ? bottomButtonClass : undefined}
        disabled={sending !== null}
      >
        {sending === "approve" ? "Approving…" : label}
      </SubmitButton>
    </form>
  );

  const errorLine = sendError ? (
    <p role="alert" className={cn("text-sm text-destructive", placement === "header" && "text-xs")}>
      {sendError}
    </p>
  ) : null;

  if (placement === "bottom") {
    const feedbackParts = [
      shotsMarkedCount > 0
        ? `${shotsMarkedCount} ${isSlideReview ? "shot" : "comment"}${shotsMarkedCount === 1 ? "" : "s"}`
        : "",
      isVideoReview && (overallComment || hasOverallAttachments) ? "your overall feedback" : "",
    ].filter(Boolean);

    return (
      <div className="space-y-3 rounded-sm border-2 border-primary/30 bg-muted/20 p-4">
        <p className="text-sm font-medium">Done reviewing?</p>
        <p className="text-sm text-muted-foreground">
          {revisionDisabled
            ? disabledReason
            : `Ready to send ${feedbackParts.join(" and ") || "your comments"} to the team.`}
        </p>
        <div className="flex flex-col gap-2 sm:flex-row">
          {revisionForm("Request Revision (send my feedback)", true)}
          {approveForm("No changes needed: Approve", true)}
        </div>
        {errorLine}
        {isVideoReview && hasVideoFeedback ? (
          <p className="text-xs text-muted-foreground">
            Approve does not send your comments. To send them, use Request Revision.
          </p>
        ) : null}
        <p className="text-xs text-muted-foreground">
          Revisions used {revisionCount} / {maxRevisions}
        </p>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2 sm:gap-6">
      <div className="hidden items-center gap-4 text-sm sm:flex">
        {isSlideReview && (
          <span className="text-muted-foreground">
            {shotsMarkedCount} shot{shotsMarkedCount === 1 ? "" : "s"} with feedback
          </span>
        )}
        {isVideoReview && (
          <span className="text-muted-foreground">
            {shotsMarkedCount} timestamped comment{shotsMarkedCount === 1 ? "" : "s"}
          </span>
        )}
        <span className="text-muted-foreground">
          Revisions used{" "}
          <span className="font-medium text-foreground">
            {revisionCount} / {maxRevisions}
          </span>
        </span>
      </div>
      <div className="flex flex-col items-end gap-1">
        <div className="flex items-center gap-2">
          {revisionForm("Request Revision", false)}
          {approveForm("Approve", false)}
        </div>
        {errorLine ? <div className="max-w-xs text-right">{errorLine}</div> : null}
      </div>
    </div>
  );
}

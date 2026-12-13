"use client";

import { createContext, useContext, useState, ReactNode } from "react";

/** Fired (on window) after a revision is sent, so the feedback panel clears its saved comments. */
export const REVISION_SENT_EVENT = "storyboard-feedback:sent";
/** Fired (on window) when the doctor's saved feedback changes, for the approve warning. */
export const FEEDBACK_CHANGED_EVENT = "storyboard-feedback:changed";

let latestSavedFeedbackCount = 0;

/** The feedback panel reports how many saved comments/photos it holds. */
export function publishSavedFeedbackCount(count: number) {
  latestSavedFeedbackCount = count;
  window.dispatchEvent(new Event(FEEDBACK_CHANGED_EVENT));
}

export function getSavedFeedbackCount() {
  return latestSavedFeedbackCount;
}

interface ReviewState {
  selectionsJson: string;
  hasSelections: boolean;
  /** Video review only: optional overall note sent with the revision. */
  overallComment?: string;
  /** Video review only: JSON of overall images ({ path, caption, usage? }[]). */
  overallAttachmentsJson?: string;
  hasOverallAttachments?: boolean;
  /** When set, the revision can't be sent yet (e.g. an unsaved comment). Shown to the user. */
  blockingReason?: string;
}

interface ReviewContextValue {
  state: ReviewState;
  update: (next: ReviewState) => void;
  /** Set while a Request Revision / Approve is being sent, so every copy of the buttons waits. */
  sending: "revision" | "approve" | null;
  setSending: (value: "revision" | "approve" | null) => void;
  /** Why the last send didn't go through (shown next to the buttons). */
  sendError: string;
  setSendError: (value: string) => void;
}

const ReviewContext = createContext<ReviewContextValue | null>(null);

export function ReviewProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<ReviewState>({
    selectionsJson: "[]",
    hasSelections: false,
  });
  const [sending, setSending] = useState<"revision" | "approve" | null>(null);
  const [sendError, setSendError] = useState("");

  return (
    <ReviewContext.Provider
      value={{ state, update: setState, sending, setSending, sendError, setSendError }}
    >
      {children}
    </ReviewContext.Provider>
  );
}

export function useReviewState() {
  return useContext(ReviewContext);
}

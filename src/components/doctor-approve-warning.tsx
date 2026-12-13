"use client";

import { useEffect, useRef, useState } from "react";
import { AlertTriangleIcon } from "lucide-react";

import { FEEDBACK_CHANGED_EVENT, getSavedFeedbackCount } from "@/components/review-context";

/**
 * Sits under the doctor's Approve / Request changes choice. If the doctor picks Approve while
 * they have written feedback, it warns that the feedback will not be sent and asks them to
 * confirm (a required tick box), so comments are never dropped by accident.
 */
export function DoctorApproveWarning() {
  const anchorRef = useRef<HTMLDivElement>(null);
  const [decision, setDecision] = useState("");
  const [savedCount, setSavedCount] = useState(0);
  const [hasOverallNote, setHasOverallNote] = useState(false);

  useEffect(() => {
    const form = anchorRef.current?.closest("form");
    if (!form) {
      return;
    }

    function readForm() {
      const chosen = form?.querySelector<HTMLInputElement>('input[name="decision"]:checked');
      setDecision(chosen?.value ?? "");
      const note = form?.querySelector<HTMLTextAreaElement>('textarea[name="overall_comment"]');
      setHasOverallNote(Boolean(note?.value.trim()));
    }
    function readFeedback() {
      setSavedCount(getSavedFeedbackCount());
    }

    readForm();
    readFeedback();
    form.addEventListener("change", readForm);
    form.addEventListener("input", readForm);
    window.addEventListener(FEEDBACK_CHANGED_EVENT, readFeedback);
    return () => {
      form.removeEventListener("change", readForm);
      form.removeEventListener("input", readForm);
      window.removeEventListener(FEEDBACK_CHANGED_EVENT, readFeedback);
    };
  }, []);

  const showWarning = decision === "approve" && (savedCount > 0 || hasOverallNote);

  return (
    <div ref={anchorRef}>
      {showWarning ? (
        <div className="space-y-3 rounded-sm border-2 border-amber-400 bg-amber-50 px-4 py-3 text-sm text-amber-950 dark:border-amber-500/50 dark:bg-amber-500/10 dark:text-amber-100">
          <p className="flex items-start gap-2 font-medium">
            <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" />
            You wrote feedback, but you chose Approve.
          </p>
          <p>
            Approving will <span className="font-semibold">not</span> send your comments or photos
            to the team. To send them, choose <span className="font-medium">Request changes</span>{" "}
            instead.
          </p>
          <label className="flex items-start gap-2">
            <input type="checkbox" name="approve_without_feedback" required className="mt-1" />
            <span>I understand. Approve without sending my feedback.</span>
          </label>
        </div>
      ) : null}
    </div>
  );
}

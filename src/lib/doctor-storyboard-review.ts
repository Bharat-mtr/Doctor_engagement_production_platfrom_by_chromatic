import {
  areSelectionsValidForStoryboard,
  getSelectionHeading,
  parseStoryboardSelectionsJson,
  sortStoryboardSelections,
  StoryboardRevisionSelection,
  StoryboardSlide,
} from "@/lib/storyboard";
import {
  DoctorStoryboardReviewSessionRow,
} from "@/lib/types";

import {
  buildDoctorReviewLink,
  DOCTOR_REVIEW_LINK_TTL_HOURS,
  generateDoctorReviewToken,
  getRequestBaseUrl,
  hashDoctorReviewToken,
  isDoctorReviewExpired,
} from "@/lib/doctor-review";

export {
  buildDoctorReviewLink,
  DOCTOR_REVIEW_LINK_TTL_HOURS,
  generateDoctorReviewToken,
  getRequestBaseUrl,
  hashDoctorReviewToken,
  isDoctorReviewExpired,
};

export function parseStoryboardReviewSelections(rawValue: string) {
  return parseStoryboardSelectionsJson(rawValue);
}

export function validateStoryboardSelectionsAgainstStoryboard(
  selections: StoryboardRevisionSelection[],
  storyboard: { slides: StoryboardSlide[] | null; storage_path: string | null },
) {
  return areSelectionsValidForStoryboard(selections, storyboard);
}

export function buildDoctorStoryboardReviewSummary(
  decision: "approve" | "changes_requested",
  overallComment: string,
  selections: StoryboardRevisionSelection[],
  overallImageCount = 0,
) {
  const lines: string[] = [];

  if (decision === "approve") {
    lines.push("Doctor approved the storyboard.");
  } else {
    lines.push("Doctor requested storyboard changes.");
  }

  const trimmedComment = overallComment.trim();
  if (trimmedComment) {
    lines.push("", "Overall feedback:", trimmedComment);
  }

  if (selections.length > 0) {
    const isTimed = selections.some((selection) => typeof selection.timestamp === "number");
    lines.push("", isTimed ? "Timestamped feedback:" : "Shot-specific feedback:", "");
    for (const selection of sortStoryboardSelections(selections)) {
      lines.push(getSelectionHeading(selection), selection.comment);
      const imageCount = selection.attachments?.length ?? 0;
      if (imageCount > 0) {
        lines.push(`(${imageCount} image${imageCount === 1 ? "" : "s"} attached)`);
      }
      lines.push("");
    }
  }

  if (overallImageCount > 0) {
    lines.push(`(${overallImageCount} overall image${overallImageCount === 1 ? "" : "s"} attached)`);
  }

  return lines.join("\n").trim();
}

export function countDoctorStoryboardReviewFeedback(
  session: Pick<
    DoctorStoryboardReviewSessionRow,
    "submitted_comment" | "submitted_selections" | "submitted_attachments"
  >,
) {
  return (
    (session.submitted_comment?.trim() ? 1 : 0) +
    (session.submitted_selections?.filter((selection) => selection.comment.trim()).length ?? 0) +
    (session.submitted_attachments?.length ?? 0)
  );
}

import {
  FeedbackAttachment,
  formatTimestamp,
  sortStoryboardSelections,
  StoredRevisionFeedback,
} from "@/lib/storyboard";

/** A storyboard comment row as loaded for export (columns may be missing on old rows). */
export interface RevisionCommentInput {
  id: string;
  comment: string;
  created_at: string;
  attachments?: unknown;
  feedback?: unknown;
}

export interface RevisionPackImage {
  /** Path in the `request-assets` bucket. */
  storagePath: string;
  /** Path inside the ZIP, e.g. `images/01-at-00m08s-hospital-front-gate.jpg`. */
  file: string;
  caption: string;
  use?: string;
}

export interface RevisionPack {
  folderName: string;
  json: Record<string, unknown>;
  text: string;
  images: RevisionPackImage[];
}

function slug(value: string, maxLength = 50) {
  const cleaned = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return cleaned.slice(0, maxLength).replace(/-+$/g, "");
}

/** `8` -> `00m08s`, `3725` -> `1h02m05s`. Colons aren't allowed in Windows file names. */
function timestampForFileName(totalSeconds: number) {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = String(Math.floor((safe % 3600) / 60)).padStart(2, "0");
  const seconds = String(safe % 60).padStart(2, "0");
  return hours > 0 ? `${hours}h${minutes}m${seconds}s` : `${minutes}m${seconds}s`;
}

/** Keeps the photo's real format (jpg, png, heic, …) in the downloaded file name. */
function extensionOf(path: string) {
  const match = path.toLowerCase().match(/\.([a-z0-9]{2,5})$/);
  if (!match) {
    return ".jpg";
  }
  return `.${match[1] === "jpeg" ? "jpg" : match[1]}`;
}

function readAttachments(value: unknown): FeedbackAttachment[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter(
    (item): item is FeedbackAttachment =>
      Boolean(item) &&
      typeof item === "object" &&
      typeof (item as FeedbackAttachment).path === "string" &&
      typeof (item as FeedbackAttachment).caption === "string",
  );
}

function readFeedback(value: unknown): StoredRevisionFeedback | null {
  if (
    value &&
    typeof value === "object" &&
    (value as StoredRevisionFeedback).kind === "storyboard_revision" &&
    Array.isArray((value as StoredRevisionFeedback).selections)
  ) {
    return value as StoredRevisionFeedback;
  }
  return null;
}

/** True for comments that came from a revision request (and so can be downloaded as a pack). */
export function isRevisionComment(comment: RevisionCommentInput) {
  return (
    readFeedback(comment.feedback) !== null ||
    readAttachments(comment.attachments).length > 0 ||
    comment.comment.startsWith("Requested storyboard changes:") ||
    comment.comment.startsWith("From the doctor's review link.")
  );
}

/**
 * Lays out one revision as a folder: feedback.json, feedback.txt and images/ with
 * names that sort in order and say what each photo is.
 */
export function buildRevisionPack({
  doctorName,
  requestId,
  requestedBy,
  comment,
}: {
  doctorName: string;
  requestId: string;
  requestedBy: string;
  comment: RevisionCommentInput;
}): RevisionPack {
  const feedback = readFeedback(comment.feedback);
  const images: RevisionPackImage[] = [];

  const addImage = (attachment: FeedbackAttachment, timestamp: number | undefined) => {
    const number = String(images.length + 1).padStart(2, "0");
    const where =
      typeof timestamp === "number" ? `at-${timestampForFileName(timestamp)}` : "overall";
    const captionPart = slug(attachment.caption);
    const file = `images/${number}-${where}${captionPart ? `-${captionPart}` : ""}${extensionOf(attachment.path)}`;
    const image: RevisionPackImage = {
      storagePath: attachment.path,
      file,
      caption: attachment.caption,
      ...(attachment.usage ? { use: attachment.usage } : {}),
    };
    images.push(image);
    return image;
  };

  const toJsonImage = (image: RevisionPackImage) => ({
    file: image.file,
    caption: image.caption,
    ...(image.use ? { use: image.use } : {}),
  });

  let timestampedComments: Record<string, unknown>[];
  let overallComment: string | null;
  let overallImages: Record<string, unknown>[];

  if (feedback) {
    timestampedComments = sortStoryboardSelections(feedback.selections).map((selection) => {
      const entryImages = (selection.attachments ?? []).map((attachment) =>
        toJsonImage(addImage(attachment, selection.timestamp)),
      );
      return typeof selection.timestamp === "number"
        ? {
            time: formatTimestamp(selection.timestamp),
            seconds: selection.timestamp,
            comment: selection.comment,
            images: entryImages,
          }
        : { shot: selection.order, comment: selection.comment, images: entryImages };
    });
    overallComment = feedback.overall_comment || null;
    overallImages = feedback.overall_attachments.map((attachment) =>
      toJsonImage(addImage(attachment, undefined)),
    );
  } else {
    // Revisions sent before structured feedback was saved: group the photos by their moment.
    const attachments = readAttachments(comment.attachments);
    const byTime = new Map<number, FeedbackAttachment[]>();
    const overall: FeedbackAttachment[] = [];
    for (const attachment of attachments) {
      if (typeof attachment.timestamp === "number") {
        byTime.set(attachment.timestamp, [...(byTime.get(attachment.timestamp) ?? []), attachment]);
      } else {
        overall.push(attachment);
      }
    }
    timestampedComments = [...byTime.entries()]
      .sort(([a], [b]) => a - b)
      .map(([seconds, group]) => ({
        time: formatTimestamp(seconds),
        seconds,
        comment: null,
        images: group.map((attachment) => toJsonImage(addImage(attachment, seconds))),
      }));
    overallComment = null;
    overallImages = overall.map((attachment) => toJsonImage(addImage(attachment, undefined)));
  }

  const source = feedback?.source ?? "ops";
  const folderName = [
    slug(doctorName) || "doctor",
    feedback?.storyboard_version ? `storyboard-v${feedback.storyboard_version}` : "",
    feedback ? `revision-${feedback.revision_number}` : `revision-${comment.created_at.slice(0, 10)}`,
    source === "doctor" ? "doctor" : "",
  ]
    .filter(Boolean)
    .join("-");

  const json: Record<string, unknown> = {
    doctor_name: doctorName,
    request_id: requestId,
    storyboard_version: feedback?.storyboard_version ?? null,
    revision_number: feedback?.revision_number ?? null,
    feedback_from: source === "doctor" ? "doctor (review link)" : "ops",
    requested_by: requestedBy,
    requested_at: comment.created_at,
    timestamped_comments: timestampedComments,
    overall: { comment: overallComment, images: overallImages },
    ...(feedback ? {} : { comment_text: comment.comment }),
  };

  const textLines = [
    `Storyboard revision for ${doctorName}`,
    feedback?.storyboard_version ? `Storyboard version: v${feedback.storyboard_version}` : null,
    feedback ? `Revision number: ${feedback.revision_number}` : null,
    `Feedback from: ${json.feedback_from as string} (${requestedBy})`,
    `Sent: ${new Date(comment.created_at).toUTCString()}`,
    "",
    "Original comment:",
    comment.comment,
    "",
    images.length > 0 ? "Images:" : "No images attached.",
    ...images.map(
      (image) => `- ${image.file}: ${image.caption}${image.use ? ` (use: ${image.use})` : ""}`,
    ),
  ];

  return {
    folderName,
    json,
    text: `${textLines.filter((line) => line !== null).join("\n").trim()}\n`,
    images,
  };
}

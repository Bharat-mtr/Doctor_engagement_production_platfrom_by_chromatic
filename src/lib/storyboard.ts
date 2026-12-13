export interface StoryboardSlide {
  order: number;
  path: string;
  label: string;
}

export interface StoryboardSlideWithUrl extends StoryboardSlide {
  url: string;
}

/** An image a reviewer attached to their feedback. Stored in the `request-assets` bucket. */
export interface FeedbackAttachment {
  path: string;
  /** Required: what the image shows. */
  caption: string;
  /** Optional, overall images only: where in the video it should be used. */
  usage?: string;
  /** Set when the image belongs to a timestamped comment. */
  timestamp?: number;
}

export interface StoryboardRevisionSelection {
  /** Slide number for slide storyboards; 1-based position (sorted by time) for video. */
  order: number;
  comment: string;
  /** Seconds into the video. Only set for video storyboards. */
  timestamp?: number;
  /** Images attached to a timestamped video comment. */
  attachments?: FeedbackAttachment[];
}

/**
 * Structured copy of one revision request, saved on its storyboard comment
 * (`storyboard_comments.feedback`) so it can be exported as JSON + images later.
 */
export interface StoredRevisionFeedback {
  kind: "storyboard_revision";
  source: "ops" | "doctor";
  storyboard_version: number | null;
  revision_number: number;
  selections: StoryboardRevisionSelection[];
  overall_comment: string;
  overall_attachments: FeedbackAttachment[];
}

export const MAX_FEEDBACK_IMAGES = 10;
const MAX_CAPTION_LENGTH = 500;

export type StoryboardKind = "slides" | "pdf" | "video";

/** Upload limit for storyboard and final videos, in MB. Matches the `storyboards` and `videos` bucket file_size_limit. */
export const VIDEO_UPLOAD_MAX_MB = 150;
export const STORYBOARD_VIDEO_MAX_BYTES = VIDEO_UPLOAD_MAX_MB * 1024 * 1024;
export const FINAL_VIDEO_MAX_BYTES = VIDEO_UPLOAD_MAX_MB * 1024 * 1024;

export const STORYBOARD_VIDEO_EXTENSIONS = [".mp4", ".mov", ".m4v", ".webm"] as const;

/** Longest timestamp we accept in feedback (6 hours), to reject garbage input. */
const MAX_TIMESTAMP_SECONDS = 6 * 60 * 60;

function getPathExtension(path: string) {
  const clean = (path.split("?")[0] ?? path).toLowerCase();
  const lastDot = clean.lastIndexOf(".");
  return lastDot >= 0 ? clean.slice(lastDot) : "";
}

export function isStoryboardVideoPath(path: string | null | undefined) {
  return Boolean(path) && (STORYBOARD_VIDEO_EXTENSIONS as readonly string[]).includes(getPathExtension(path!));
}

/**
 * Works out how a storyboard should be shown. No DB column needed: slides are
 * present for ZIP uploads, and video vs PDF is decided by the stored file's extension.
 */
export function getStoryboardKind(storyboard: {
  slides?: StoryboardSlide[] | null;
  storage_path?: string | null;
}): StoryboardKind {
  if ((storyboard.slides?.length ?? 0) > 0) {
    return "slides";
  }
  return isStoryboardVideoPath(storyboard.storage_path) ? "video" : "pdf";
}

export function formatTimestamp(totalSeconds: number) {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const ss = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${ss}` : `${minutes}:${ss}`;
}

export function getSelectionHeading(selection: StoryboardRevisionSelection) {
  return typeof selection.timestamp === "number"
    ? `At ${formatTimestamp(selection.timestamp)}`
    : `Shot ${selection.order}`;
}

function sortSelections(selections: StoryboardRevisionSelection[]) {
  return [...selections].sort(
    (a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0) || a.order - b.order,
  );
}

/** Parses the `selections_json` payload sent by the review UIs. Throws on malformed input. */
export function parseStoryboardSelectionsJson(rawValue: string): StoryboardRevisionSelection[] {
  if (!rawValue) {
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawValue);
  } catch {
    throw new Error("Invalid storyboard review payload.");
  }

  if (!Array.isArray(parsed)) {
    throw new Error("Invalid storyboard review payload.");
  }

  const selections: StoryboardRevisionSelection[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") {
      throw new Error("Invalid storyboard review payload.");
    }

    const maybeOrder = "order" in item ? item.order : undefined;
    const maybeComment = "comment" in item ? item.comment : undefined;
    const maybeTimestamp = "timestamp" in item ? item.timestamp : undefined;

    if (
      typeof maybeOrder !== "number" ||
      !Number.isInteger(maybeOrder) ||
      maybeOrder <= 0 ||
      typeof maybeComment !== "string"
    ) {
      throw new Error("Invalid storyboard review payload.");
    }

    if (
      maybeTimestamp !== undefined &&
      (typeof maybeTimestamp !== "number" ||
        !Number.isFinite(maybeTimestamp) ||
        maybeTimestamp < 0 ||
        maybeTimestamp > MAX_TIMESTAMP_SECONDS)
    ) {
      throw new Error("Invalid storyboard review payload.");
    }

    const comment = maybeComment.trim();
    const attachments =
      "attachments" in item && item.attachments !== undefined
        ? parseFeedbackAttachments(item.attachments, { allowUsage: false })
        : [];
    if (comment) {
      selections.push({
        order: maybeOrder,
        comment,
        ...(typeof maybeTimestamp === "number"
          ? { timestamp: Math.round(maybeTimestamp * 10) / 10 }
          : {}),
        ...(attachments.length > 0 ? { attachments } : {}),
      });
    }
  }

  return selections;
}

/**
 * Validates image attachments from a review payload. Every image needs a path and a caption.
 * Throws on malformed input.
 */
export function parseFeedbackAttachments(
  value: unknown,
  { allowUsage }: { allowUsage: boolean },
): FeedbackAttachment[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value) || value.length > MAX_FEEDBACK_IMAGES) {
    throw new Error("Invalid storyboard review payload.");
  }

  return value.map((item) => {
    if (!item || typeof item !== "object") {
      throw new Error("Invalid storyboard review payload.");
    }
    const path = "path" in item && typeof item.path === "string" ? item.path.trim() : "";
    const caption = "caption" in item && typeof item.caption === "string" ? item.caption.trim() : "";
    const usage =
      allowUsage && "usage" in item && typeof item.usage === "string" ? item.usage.trim() : "";

    if (!path || path.includes("..")) {
      throw new Error("Invalid storyboard review payload.");
    }
    if (!caption) {
      throw new Error("Every image needs a caption.");
    }

    return {
      path,
      caption: caption.slice(0, MAX_CAPTION_LENGTH),
      ...(usage ? { usage: usage.slice(0, MAX_CAPTION_LENGTH) } : {}),
    };
  });
}

/** Parses the `overall_attachments_json` field. Throws on malformed input. */
export function parseOverallAttachmentsJson(rawValue: string): FeedbackAttachment[] {
  if (!rawValue.trim()) {
    return [];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawValue);
  } catch {
    throw new Error("Invalid storyboard review payload.");
  }
  return parseFeedbackAttachments(parsed, { allowUsage: true });
}

/** All images in one revision: timestamped ones first (in time order), then overall ones. */
export function collectFeedbackAttachments(
  selections: StoryboardRevisionSelection[],
  overall: FeedbackAttachment[],
): FeedbackAttachment[] {
  return [
    ...sortSelections(selections).flatMap((selection) =>
      (selection.attachments ?? []).map((attachment) => ({
        ...attachment,
        ...(typeof selection.timestamp === "number" ? { timestamp: selection.timestamp } : {}),
      })),
    ),
    ...overall,
  ];
}

/** Every attachment must sit in the request's company folder of `request-assets`. */
export function areAttachmentPathsAllowed(attachments: FeedbackAttachment[], companyId: string) {
  return attachments.every((attachment) => attachment.path.startsWith(`${companyId}/`));
}

/** Slide feedback must point at real slides; video feedback must carry a timestamp. */
export function areSelectionsValidForStoryboard(
  selections: StoryboardRevisionSelection[],
  storyboard: { slides?: StoryboardSlide[] | null; storage_path?: string | null },
) {
  if (selections.length === 0) {
    return true;
  }

  const kind = getStoryboardKind(storyboard);
  if (kind === "video") {
    return selections.every((selection) => typeof selection.timestamp === "number");
  }
  if (kind === "slides") {
    const validOrders = new Set((storyboard.slides ?? []).map((slide) => slide.order));
    return selections.every(
      (selection) => selection.timestamp === undefined && validOrders.has(selection.order),
    );
  }
  return false;
}

export function buildStoryboardRevisionSummary(
  selections: StoryboardRevisionSelection[],
) {
  const normalizedSelections = sortSelections(
    selections
      .map((selection) => ({ ...selection, comment: selection.comment.trim() }))
      .filter((selection) => selection.comment.length > 0),
  );

  if (normalizedSelections.length === 0) {
    return "";
  }

  return [
    "Requested storyboard changes:",
    "",
    ...normalizedSelections.flatMap((selection) => [
      getSelectionHeading(selection),
      selection.comment,
      ...(selection.attachments?.length
        ? [`(${selection.attachments.length} image${selection.attachments.length === 1 ? "" : "s"} attached)`]
        : []),
      "",
    ]),
  ]
    .join("\n")
    .trim();
}

export function sortStoryboardSelections(selections: StoryboardRevisionSelection[]) {
  return sortSelections(selections);
}

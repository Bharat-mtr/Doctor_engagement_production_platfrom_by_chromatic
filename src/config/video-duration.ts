/**
 * Target length of the final video, chosen by ops on the intake form.
 * Stored as the human-readable value in `form_data.video_duration`.
 * Kept out of REQUEST_FORM_FIELDS so it is not shown on the doctor's review link.
 */
export const VIDEO_DURATION_OPTIONS = ["1 minute", "2 minutes"] as const;

export const DEFAULT_VIDEO_DURATION = "1 minute";

export type VideoDuration = (typeof VIDEO_DURATION_OPTIONS)[number];

export const VIDEO_DURATION_FIELD = {
  key: "video_duration",
  label: "Video Duration",
  description: "How long should the final video be?",
} as const;

export function isVideoDuration(value: unknown): value is VideoDuration {
  return typeof value === "string" && (VIDEO_DURATION_OPTIONS as readonly string[]).includes(value);
}

-- Saves each storyboard revision request in a structured form, so admins can download it
-- as a "revision pack" (feedback.json + named images).
--
-- storyboard_comments.feedback:
--   { kind: "storyboard_revision", source: "ops" | "doctor", storyboard_version, revision_number,
--     selections: [...timestamped / per-shot comments with their images],
--     overall_comment, overall_attachments }
--   Empty (null) on plain chat messages and on revisions sent before this was run.
--
-- Safe to run more than once. Until it is run, revisions still send normally; their pack just
-- has the photos and the comment text, without the comments split out per timestamp.

alter table storyboard_comments
  add column if not exists feedback jsonb;

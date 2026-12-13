-- Lets storyboard feedback carry images with captions.
--
-- storyboard_comments.attachments:
--   images sent with a revision request, as [{ path, caption, usage?, timestamp? }]
--   (path is in the `request-assets` bucket; timestamp is set for images on a timestamped comment).
-- doctor_storyboard_review_sessions.submitted_attachments:
--   overall images a doctor added on their review link, as [{ path, caption, usage? }].
--   Images on the doctor's timestamped comments live inside submitted_selections.
--
-- Safe to run more than once. Until it is run, feedback without images keeps working;
-- sending images fails.

alter table storyboard_comments
  add column if not exists attachments jsonb not null default '[]'::jsonb;

alter table doctor_storyboard_review_sessions
  add column if not exists submitted_attachments jsonb not null default '[]'::jsonb;

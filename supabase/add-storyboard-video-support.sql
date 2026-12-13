-- Allow video storyboards (MP4 / MOV / M4V / WEBM) up to 100 MB alongside ZIP slides and PDFs.
-- Storyboard type is derived from the stored file's extension in app code, so no table change is needed.
-- Note: the project-wide upload limit (Dashboard → Storage → Settings) must also be >= 100 MB.

update storage.buckets
set
  file_size_limit = 104857600, -- 100 MB
  allowed_mime_types = null    -- ZIP, PDF, images (extracted slides) and video are all stored here
where id = 'storyboards';

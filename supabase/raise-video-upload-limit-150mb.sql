-- Raise the storyboard video and final video upload limit to 150 MB.
-- Note: the project-wide upload limit (Dashboard → Project Settings → Storage) must also be >= 150 MB,
-- otherwise Supabase rejects bigger files with "The object exceeded the maximum allowed size".

update storage.buckets
set file_size_limit = 157286400 -- 150 MB
where id in ('storyboards', 'videos');

"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  ClockIcon,
  ImageIcon,
  ImagePlusIcon,
  LightbulbIcon,
  MessageSquarePlusIcon,
  PencilIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";

import {
  publishSavedFeedbackCount,
  REVISION_SENT_EVENT,
  useReviewState,
} from "@/components/review-context";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  FeedbackAttachment,
  formatTimestamp,
  MAX_FEEDBACK_IMAGES,
  StoryboardRevisionSelection,
} from "@/lib/storyboard";
import { isAllowedPhoto, PHOTO_ACCEPT, PHOTO_FORMATS_LABEL } from "@/lib/photo-formats";
import { FeedbackUploadTarget, uploadFeedbackImage } from "@/lib/upload-feedback-image";

type DraftImage = {
  id: string;
  path: string;
  caption: string;
  usage: string;
  /** Local preview; empty for images restored after a page refresh. */
  previewUrl: string;
  uploading: boolean;
  error: string;
};

type TimedComment = {
  id: string;
  timestamp: number;
  comment: string;
  images: DraftImage[];
  saved: boolean;
  /** Message shown when Save is pressed but something is missing. */
  saveError: string;
};

type StoredDraft = {
  comments: { id: string; timestamp: number; comment: string; saved: boolean; images: { path: string; caption: string }[] }[];
  overallComment: string;
  overallImages: { path: string; caption: string; usage: string }[];
  overallSaved?: boolean;
};

interface VideoStoryboardFeedbackProps {
  url: string;
  /**
   * "context": publish feedback to the ReviewProvider (ops header actions read it).
   * "input": render hidden form inputs (doctor review form).
   */
  output: "context" | "input";
  /** Unique per storyboard version, so drafts survive a refresh without leaking into the next version. */
  draftKey: string;
  uploadTarget: FeedbackUploadTarget;
  /** Ops review shows its own overall note box; the doctor page already has one. */
  showOverallComment: boolean;
}

const subscribeNever = () => () => {};

/** Renders only in the browser, so the saved draft can be read from localStorage without a hydration mismatch. */
export function VideoStoryboardFeedback(props: VideoStoryboardFeedbackProps) {
  const isBrowser = useSyncExternalStore(subscribeNever, () => true, () => false);
  if (!isBrowser) {
    return <div className="aspect-video w-full rounded-lg border bg-black" />;
  }
  return <VideoStoryboardFeedbackPanel {...props} />;
}

const DRAFT_PREFIX = "storyboard-feedback:";

function storageKeyFor(draftKey: string) {
  return `${DRAFT_PREFIX}${draftKey}`;
}

/** Ids for comments and images. crypto.randomUUID only exists on https/localhost. */
function newId() {
  return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

/** Deletes saved drafts from earlier storyboard versions of the same request (e.g. "ops:<id>:v1"). */
function removeOlderDrafts(draftKey: string) {
  const parts = draftKey.split(":");
  if (parts.length < 3) {
    return;
  }
  const requestPrefix = storageKeyFor(`${parts[0]}:${parts[1]}:`);
  try {
    for (let index = window.localStorage.length - 1; index >= 0; index -= 1) {
      const key = window.localStorage.key(index);
      if (key && key.startsWith(requestPrefix) && key !== storageKeyFor(draftKey)) {
        window.localStorage.removeItem(key);
      }
    }
  } catch {
    // Storage blocked: nothing to clean up.
  }
}

/** Removes a saved draft, e.g. once the doctor's review has been submitted. */
export function ClearFeedbackDraft({ draftKey }: { draftKey: string }) {
  useEffect(() => {
    try {
      window.localStorage.removeItem(storageKeyFor(draftKey));
    } catch {
      // Storage blocked: nothing to clear.
    }
  }, [draftKey]);
  return null;
}

function readDraft(draftKey: string): StoredDraft | null {
  try {
    const raw = window.localStorage.getItem(storageKeyFor(draftKey));
    return raw ? (JSON.parse(raw) as StoredDraft) : null;
  } catch {
    return null;
  }
}

function restoredImage(path: string, caption: string, usage = ""): DraftImage {
  return { id: newId(), path, caption, usage, previewUrl: "", uploading: false, error: "" };
}

function validateImages(images: DraftImage[]) {
  if (images.some((image) => image.uploading)) {
    return "Wait for the images to finish uploading.";
  }
  if (images.some((image) => image.error)) {
    return "Remove the image that failed to upload, or add it again.";
  }
  if (images.some((image) => !image.caption.trim())) {
    return "Every image needs a caption saying what it shows.";
  }
  return "";
}

function VideoStoryboardFeedbackPanel({
  url,
  output,
  draftKey,
  uploadTarget,
  showOverallComment,
}: VideoStoryboardFeedbackProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const pendingFocusId = useRef<string | null>(null);
  const [initialDraft] = useState(() => readDraft(draftKey));
  const [currentTime, setCurrentTime] = useState(0);
  const [comments, setComments] = useState<TimedComment[]>(() =>
    (initialDraft?.comments ?? []).map((entry) => ({
      id: entry.id,
      timestamp: entry.timestamp,
      comment: entry.comment,
      saved: entry.saved,
      saveError: "",
      images: entry.images.map((image) => restoredImage(image.path, image.caption)),
    })),
  );
  const [overallComment, setOverallComment] = useState(initialDraft?.overallComment ?? "");
  const [overallImages, setOverallImages] = useState<DraftImage[]>(() =>
    (initialDraft?.overallImages ?? []).map((image) =>
      restoredImage(image.path, image.caption, image.usage),
    ),
  );
  const [overallSaved, setOverallSaved] = useState(initialDraft?.overallSaved ?? false);
  const [overallSaveError, setOverallSaveError] = useState("");
  const review = useReviewState();
  const updateReview = review?.update;

  const sortedComments = useMemo(
    () => [...comments].sort((a, b) => a.timestamp - b.timestamp),
    [comments],
  );
  const savedComments = sortedComments.filter((entry) => entry.saved);
  const unsavedCount = comments.length - savedComments.length;

  const selections: StoryboardRevisionSelection[] = useMemo(
    () =>
      sortedComments
        .filter((entry) => entry.saved && entry.comment.trim())
        .map((entry, index) => {
          const attachments = entry.images
            .filter((image) => image.path && image.caption.trim())
            .map((image) => ({ path: image.path, caption: image.caption.trim() }));
          return {
            order: index + 1,
            timestamp: entry.timestamp,
            comment: entry.comment.trim(),
            ...(attachments.length > 0 ? { attachments } : {}),
          };
        }),
    [sortedComments],
  );
  const overallAttachments: FeedbackAttachment[] = useMemo(
    () =>
      overallImages
        .filter((image) => image.path && image.caption.trim())
        .map((image) => ({
          path: image.path,
          caption: image.caption.trim(),
          ...(image.usage.trim() ? { usage: image.usage.trim() } : {}),
        })),
    [overallImages],
  );

  const overallHasContent =
    (showOverallComment && overallComment.trim().length > 0) || overallImages.length > 0;
  const overallUnsaved = overallHasContent && !overallSaved;
  // Overall feedback is only sent once it has been saved.
  const sentOverallComment = overallSaved && showOverallComment ? overallComment.trim() : "";
  const sentOverallAttachments = useMemo(
    () => (overallSaved ? overallAttachments : []),
    [overallSaved, overallAttachments],
  );
  const blockingReason =
    unsavedCount > 0
      ? `You have ${unsavedCount} unsaved comment${unsavedCount === 1 ? "" : "s"}. Tap Save on it, or delete it.`
      : overallUnsaved
        ? "Your overall feedback isn't saved yet. Tap Save under it, or remove it."
        : "";

  const selectionsJson = useMemo(() => JSON.stringify(selections), [selections]);
  const overallAttachmentsJson = useMemo(
    () => JSON.stringify(sentOverallAttachments),
    [sentOverallAttachments],
  );

  useEffect(() => {
    if (output === "context") {
      updateReview?.({
        selectionsJson,
        hasSelections: selections.length > 0,
        overallComment: sentOverallComment,
        overallAttachmentsJson,
        hasOverallAttachments: sentOverallAttachments.length > 0,
        blockingReason,
      });
    }
  }, [
    output,
    updateReview,
    selectionsJson,
    selections.length,
    sentOverallComment,
    overallAttachmentsJson,
    sentOverallAttachments.length,
    blockingReason,
  ]);

  // Drafts from earlier storyboard versions of this request are no longer needed.
  useEffect(() => {
    removeOlderDrafts(draftKey);
  }, [draftKey]);

  // Once the revision has been sent, the saved comments are done with: start fresh.
  useEffect(() => {
    function handleSent() {
      setComments([]);
      setOverallComment("");
      setOverallImages([]);
      setOverallSaved(false);
      setOverallSaveError("");
      try {
        window.localStorage.removeItem(storageKeyFor(draftKey));
      } catch {
        // Storage blocked: nothing to clear.
      }
    }
    window.addEventListener(REVISION_SENT_EVENT, handleSent);
    return () => window.removeEventListener(REVISION_SENT_EVENT, handleSent);
  }, [draftKey]);

  // Lets the doctor's approve warning know whether there is saved feedback.
  useEffect(() => {
    if (output === "input") {
      publishSavedFeedbackCount(selections.length + sentOverallAttachments.length);
    }
  }, [output, selections.length, sentOverallAttachments.length]);

  // Keep the work on this device so a refresh or accidental close doesn't lose it.
  useEffect(() => {
    const draft: StoredDraft = {
      comments: comments.map((entry) => ({
        id: entry.id,
        timestamp: entry.timestamp,
        comment: entry.comment,
        saved: entry.saved,
        images: entry.images
          .filter((image) => image.path)
          .map((image) => ({ path: image.path, caption: image.caption })),
      })),
      overallComment,
      overallImages: overallImages
        .filter((image) => image.path)
        .map((image) => ({ path: image.path, caption: image.caption, usage: image.usage })),
      overallSaved,
    };
    try {
      if (draft.comments.length === 0 && !draft.overallComment && draft.overallImages.length === 0) {
        window.localStorage.removeItem(storageKeyFor(draftKey));
      } else {
        window.localStorage.setItem(storageKeyFor(draftKey), JSON.stringify(draft));
      }
    } catch {
      // Storage full or blocked (private mode): the feedback still works, it just won't survive a refresh.
    }
  }, [comments, overallComment, overallImages, overallSaved, draftKey]);

  function updateComment(id: string, patch: Partial<TimedComment>) {
    setComments((current) => current.map((item) => (item.id === id ? { ...item, ...patch } : item)));
  }

  function updateCommentImage(commentId: string, imageId: string, patch: Partial<DraftImage>) {
    setComments((current) =>
      current.map((item) =>
        item.id === commentId
          ? {
              ...item,
              images: item.images.map((image) =>
                image.id === imageId ? { ...image, ...patch } : image,
              ),
            }
          : item,
      ),
    );
  }

  function saveOverall() {
    if (!overallHasContent) {
      setOverallSaveError("Write a note or add a photo first, or leave this section empty.");
      return;
    }
    const imageProblem = validateImages(overallImages);
    if (imageProblem) {
      setOverallSaveError(imageProblem);
      return;
    }
    setOverallComment((current) => current.trim());
    setOverallSaveError("");
    setOverallSaved(true);
  }

  function clearOverall() {
    setOverallComment("");
    setOverallImages([]);
    setOverallSaveError("");
    setOverallSaved(false);
  }

  function editOverall() {
    setOverallSaveError("");
    setOverallSaved(false);
  }

  function updateOverallImage(imageId: string, patch: Partial<DraftImage>) {
    setOverallSaveError("");
    setOverallImages((current) =>
      current.map((image) => (image.id === imageId ? { ...image, ...patch } : image)),
    );
  }

  function startUploads(
    files: File[],
    room: number,
    add: (images: DraftImage[]) => void,
    patch: (imageId: string, value: Partial<DraftImage>) => void,
  ) {
    const accepted = files.filter((file) => file.size > 0).slice(0, Math.max(0, room));
    const drafts = accepted.map((file) => {
      const isPhoto = isAllowedPhoto(file);
      return {
        id: newId(),
        path: "",
        caption: "",
        usage: "",
        previewUrl: isPhoto ? URL.createObjectURL(file) : "",
        uploading: isPhoto,
        error: isPhoto
          ? ""
          : `"${file.name}" isn't a photo. Use ${PHOTO_FORMATS_LABEL}, or remove it.`,
      };
    });
    add(drafts);
    drafts.forEach((draft, index) => {
      if (draft.error) {
        return;
      }
      uploadFeedbackImage(accepted[index], uploadTarget)
        .then((path) => patch(draft.id, { path, uploading: false, error: "" }))
        .catch((uploadError: unknown) =>
          patch(draft.id, {
            uploading: false,
            error: uploadError instanceof Error ? uploadError.message : "Upload failed.",
          }),
        );
    });
  }

  function addCommentAtCurrentTime() {
    const video = videoRef.current;
    video?.pause();
    const timestamp = Math.round((video?.currentTime ?? currentTime) * 10) / 10;
    const id = newId();
    setComments((current) => [
      ...current,
      { id, timestamp, comment: "", images: [], saved: false, saveError: "" },
    ]);
    pendingFocusId.current = id;
  }

  function saveComment(entry: TimedComment) {
    if (!entry.comment.trim()) {
      updateComment(entry.id, { saveError: "Write what should change at this moment." });
      return;
    }
    const imageProblem = validateImages(entry.images);
    if (imageProblem) {
      updateComment(entry.id, { saveError: imageProblem });
      return;
    }
    updateComment(entry.id, { saved: true, saveError: "", comment: entry.comment.trim() });
  }

  function seekTo(timestamp: number) {
    const video = videoRef.current;
    if (!video) {
      return;
    }
    video.currentTime = timestamp;
    video.pause();
    video.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  const sendLabel = output === "context" ? "Request Revision" : "Submit Storyboard Review";

  return (
    <div className="space-y-4">
      {output === "input" ? (
        <>
          <input type="hidden" name="selections_json" value={selectionsJson} />
          <input type="hidden" name="overall_attachments_json" value={overallAttachmentsJson} />
        </>
      ) : null}

      <div className="flex items-start gap-2.5 rounded-sm border border-amber-300 bg-amber-50 px-3 py-3 text-sm dark:border-amber-500/40 dark:bg-amber-500/10">
        <LightbulbIcon className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" />
        <div className="space-y-0.5">
          <p className="font-medium text-amber-900 dark:text-amber-200">How to give feedback</p>
          <ol className="list-decimal space-y-0.5 pl-4 text-xs leading-5 text-amber-900/80 dark:text-amber-200/80">
            <li>Pause the video where you want a change.</li>
            <li>
              Tap <span className="font-medium">Comment at this moment</span>, write the change, add
              a photo if it helps, then tap <span className="font-medium">Save</span>.
            </li>
            <li>
              When all your comments are saved, tap{" "}
              <span className="font-medium">{sendLabel}</span> to send them to the team.
            </li>
          </ol>
        </div>
      </div>

      <div className="overflow-hidden rounded-lg border bg-black">
        <video
          ref={videoRef}
          src={url}
          controls
          playsInline
          preload="metadata"
          className="aspect-video w-full"
          onTimeUpdate={(event) => setCurrentTime(event.currentTarget.currentTime)}
          onSeeked={(event) => setCurrentTime(event.currentTarget.currentTime)}
        />
      </div>

      <Button type="button" onClick={addCommentAtCurrentTime} className="w-full gap-1.5 sm:w-auto">
        <MessageSquarePlusIcon className="size-4" />
        Comment at this moment ({formatTimestamp(currentTime)})
      </Button>

      {savedComments.length > 0 && unsavedCount === 0 && !overallUnsaved ? (
        <div className="flex items-start gap-2 rounded-sm border border-emerald-300 bg-emerald-50 px-3 py-2.5 text-sm text-emerald-900 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-200">
          <CheckCircle2Icon className="mt-0.5 size-4 shrink-0" />
          <p>
            {savedComments.length} comment{savedComments.length === 1 ? "" : "s"} saved. When you are
            done, tap <span className="font-medium">{sendLabel}</span> to send{" "}
            {savedComments.length === 1 ? "it" : "them"} to the team.
          </p>
        </div>
      ) : null}

      {overallUnsaved && unsavedCount === 0 ? (
        <div className="flex items-start gap-2 rounded-sm border border-amber-400 bg-amber-50 px-3 py-2.5 text-sm text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
          <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" />
          <p>
            Your overall feedback is not saved yet. Tap <span className="font-medium">Save</span> under
            it, or it won&apos;t be sent.
          </p>
        </div>
      ) : null}

      {unsavedCount > 0 ? (
        <div className="relative flex items-start gap-2 rounded-sm border border-amber-400 bg-amber-50 px-3 py-2.5 text-sm text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-200">
          <AlertTriangleIcon className="mt-0.5 size-4 shrink-0" />
          <p>
            {unsavedCount} comment{unsavedCount === 1 ? " is" : "s are"} not saved yet. Tap{" "}
            <span className="font-medium">Save</span> on {unsavedCount === 1 ? "it" : "each one"}, or
            it won&apos;t be sent.
          </p>
        </div>
      ) : null}

      {output === "input" ? <SubmitGuard reason={blockingReason} /> : null}

      {sortedComments.length > 0 ? (
        <ul className="space-y-3">
          {sortedComments.map((entry) => (
            <li
              key={entry.id}
              className={
                entry.saved
                  ? "rounded-sm border bg-muted/20 p-3"
                  : "rounded-sm border-2 border-primary/40 p-3"
              }
            >
              <div className="mb-2 flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => seekTo(entry.timestamp)}
                  className="inline-flex items-center gap-1.5 rounded-sm bg-muted px-2 py-1 font-mono text-xs font-medium hover:bg-muted/70"
                  title="Jump to this moment"
                >
                  <ClockIcon className="size-3.5" />
                  {formatTimestamp(entry.timestamp)}
                </button>
                {entry.saved ? (
                  <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
                    <CheckCircle2Icon className="size-3.5" />
                    Saved
                  </span>
                ) : (
                  <span className="text-xs font-medium text-amber-700 dark:text-amber-400">
                    Not saved yet
                  </span>
                )}
              </div>

              {entry.saved ? (
                <>
                  <p className="whitespace-pre-wrap text-sm">{entry.comment}</p>
                  {entry.images.length > 0 ? (
                    <ul className="mt-2 grid gap-2 sm:grid-cols-2">
                      {entry.images.map((image) => (
                        <li key={image.id} className="flex items-center gap-2 rounded-sm border bg-background p-2">
                          <Thumbnail image={image} />
                          <p className="min-w-0 text-xs text-muted-foreground">{image.caption}</p>
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  <div className="mt-3 flex gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      className="gap-1.5"
                      onClick={() => updateComment(entry.id, { saved: false })}
                    >
                      <PencilIcon className="size-3.5" />
                      Edit
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="gap-1.5 text-muted-foreground hover:text-destructive"
                      onClick={() =>
                        setComments((current) => current.filter((item) => item.id !== entry.id))
                      }
                    >
                      <Trash2Icon className="size-3.5" />
                      Delete
                    </Button>
                  </div>
                </>
              ) : (
                <div className="space-y-3">
                  <Textarea
                    ref={(node) => {
                      if (node && pendingFocusId.current === entry.id) {
                        pendingFocusId.current = null;
                        node.focus();
                      }
                    }}
                    value={entry.comment}
                    onChange={(event) =>
                      updateComment(entry.id, { comment: event.target.value, saveError: "" })
                    }
                    rows={2}
                    placeholder="What should change at this moment?"
                  />

                  <ImageList
                    images={entry.images}
                    showUsage={false}
                    onChange={(imageId, patch) => {
                      updateCommentImage(entry.id, imageId, patch);
                      updateComment(entry.id, { saveError: "" });
                    }}
                    onRemove={(imageId) =>
                      updateComment(entry.id, {
                        images: entry.images.filter((image) => image.id !== imageId),
                        saveError: "",
                      })
                    }
                  />

                  <ImagePickerButton
                    label="Add photo to this comment"
                    disabled={entry.images.length >= MAX_FEEDBACK_IMAGES}
                    onFiles={(files) =>
                      startUploads(
                        files,
                        MAX_FEEDBACK_IMAGES - entry.images.length,
                        (images) =>
                          setComments((current) =>
                            current.map((item) =>
                              item.id === entry.id
                                ? { ...item, images: [...item.images, ...images], saveError: "" }
                                : item,
                            ),
                          ),
                        (imageId, patch) => updateCommentImage(entry.id, imageId, patch),
                      )
                    }
                  />

                  {entry.saveError ? (
                    <p className="text-sm text-destructive">{entry.saveError}</p>
                  ) : null}

                  <div className="flex gap-2">
                    <Button type="button" size="sm" className="gap-1.5" onClick={() => saveComment(entry)}>
                      <CheckCircle2Icon className="size-3.5" />
                      Save
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="gap-1.5 text-muted-foreground hover:text-destructive"
                      onClick={() =>
                        setComments((current) => current.filter((item) => item.id !== entry.id))
                      }
                    >
                      <Trash2Icon className="size-3.5" />
                      Delete
                    </Button>
                  </div>
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : null}

      <div
        className={
          overallSaved
            ? "space-y-3 rounded-sm border bg-muted/20 p-4"
            : overallHasContent
              ? "space-y-4 rounded-sm border-2 border-primary/40 p-4"
              : "space-y-4 rounded-sm border p-4"
        }
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-sm font-medium">Overall feedback (optional)</p>
            {!overallSaved ? (
              <p className="text-xs leading-5 text-muted-foreground">
                Not needed if your timestamped comments cover everything. Use this for general
                notes, or to share photos the team should use in the video.
              </p>
            ) : null}
          </div>
          {overallSaved ? (
            <span className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400">
              <CheckCircle2Icon className="size-3.5" />
              Saved
            </span>
          ) : overallHasContent ? (
            <span className="shrink-0 text-xs font-medium text-amber-700 dark:text-amber-400">
              Not saved yet
            </span>
          ) : null}
        </div>

        {overallSaved ? (
          <>
            {showOverallComment && overallComment ? (
              <p className="whitespace-pre-wrap text-sm">{overallComment}</p>
            ) : null}
            {overallImages.length > 0 ? (
              <ul className="grid gap-2 sm:grid-cols-2">
                {overallImages.map((image) => (
                  <li key={image.id} className="flex items-center gap-2 rounded-sm border bg-background p-2">
                    <Thumbnail image={image} />
                    <div className="min-w-0 text-xs">
                      <p className="text-foreground">{image.caption}</p>
                      {image.usage ? (
                        <p className="text-muted-foreground">Use: {image.usage}</p>
                      ) : null}
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="flex gap-2">
              <Button type="button" variant="outline" size="sm" className="gap-1.5" onClick={editOverall}>
                <PencilIcon className="size-3.5" />
                Edit
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="gap-1.5 text-muted-foreground hover:text-destructive"
                onClick={clearOverall}
              >
                <Trash2Icon className="size-3.5" />
                Remove
              </Button>
            </div>
          </>
        ) : (
          <>
            {showOverallComment ? (
              <div className="space-y-1.5">
                <Label htmlFor="video_overall_comment">General notes</Label>
                <Textarea
                  id="video_overall_comment"
                  value={overallComment}
                  onChange={(event) => {
                    setOverallComment(event.target.value);
                    setOverallSaveError("");
                  }}
                  rows={3}
                  placeholder="Anything about the whole video (optional)"
                />
              </div>
            ) : null}

            <div className="space-y-2">
              <p className="text-sm font-medium">Photos for the video</p>
              <ImageList
                images={overallImages}
                showUsage
                onChange={updateOverallImage}
                onRemove={(imageId) => {
                  setOverallSaveError("");
                  setOverallImages((current) => current.filter((image) => image.id !== imageId));
                }}
              />
              <ImagePickerButton
                label="Add photos"
                disabled={overallImages.length >= MAX_FEEDBACK_IMAGES}
                onFiles={(files) =>
                  startUploads(
                    files,
                    MAX_FEEDBACK_IMAGES - overallImages.length,
                    (images) => {
                      setOverallSaveError("");
                      setOverallImages((current) => [...current, ...images]);
                    },
                    updateOverallImage,
                  )
                }
              />
            </div>

            {overallSaveError ? <p className="text-sm text-destructive">{overallSaveError}</p> : null}

            {overallHasContent ? (
              <div className="flex gap-2">
                <Button type="button" size="sm" className="gap-1.5" onClick={saveOverall}>
                  <CheckCircle2Icon className="size-3.5" />
                  Save
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="gap-1.5 text-muted-foreground hover:text-destructive"
                  onClick={clearOverall}
                >
                  <Trash2Icon className="size-3.5" />
                  Remove
                </Button>
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Blocks the doctor's (server-rendered) form from submitting while feedback is incomplete,
 * using the browser's own required-field check.
 */
function SubmitGuard({ reason }: { reason: string }) {
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.setCustomValidity(reason);
  }, [reason]);
  return (
    <input
      ref={inputRef}
      aria-hidden
      tabIndex={-1}
      value=""
      onChange={() => {}}
      className="pointer-events-none h-px w-full opacity-0"
    />
  );
}

function Thumbnail({ image }: { image: DraftImage }) {
  return (
    <div className="flex h-14 w-14 shrink-0 items-center justify-center overflow-hidden rounded-sm border bg-muted">
      {image.previewUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={image.previewUrl} alt="" className="h-full w-full object-cover" />
      ) : (
        <ImageIcon className="size-5 text-muted-foreground" />
      )}
    </div>
  );
}

function ImageList({
  images,
  showUsage,
  onChange,
  onRemove,
}: {
  images: DraftImage[];
  showUsage: boolean;
  onChange: (imageId: string, patch: Partial<DraftImage>) => void;
  onRemove: (imageId: string) => void;
}) {
  if (images.length === 0) {
    return null;
  }
  return (
    <ul className="space-y-2">
      {images.map((image) => (
        <li key={image.id} className="flex gap-3 rounded-sm border bg-background p-2.5">
          <Thumbnail image={image} />
          <div className="min-w-0 flex-1 space-y-2">
            {image.uploading ? (
              <p className="text-xs text-muted-foreground">Uploading…</p>
            ) : image.error ? (
              <p className="text-xs text-destructive">{image.error}</p>
            ) : null}
            <div className="space-y-1">
              <Label className="text-xs">Caption *</Label>
              <Input
                value={image.caption}
                onChange={(event) => onChange(image.id, { caption: event.target.value })}
                placeholder="What is this photo? e.g. Hospital front gate"
                aria-invalid={!image.caption.trim()}
                className="h-9 text-sm"
              />
            </div>
            {showUsage ? (
              <div className="space-y-1">
                <Label className="text-xs">Where should it be used? (optional)</Label>
                <Input
                  value={image.usage}
                  onChange={(event) => onChange(image.id, { usage: event.target.value })}
                  placeholder="e.g. In the hospital shot, or at the end"
                  className="h-9 text-sm"
                />
              </div>
            ) : null}
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 shrink-0 text-muted-foreground hover:text-destructive"
            onClick={() => onRemove(image.id)}
            aria-label="Remove photo"
          >
            <XIcon className="size-4" />
          </Button>
        </li>
      ))}
    </ul>
  );
}

function ImagePickerButton({
  label,
  disabled,
  onFiles,
}: {
  label: string;
  disabled?: boolean;
  onFiles: (files: File[]) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept={PHOTO_ACCEPT}
        multiple
        hidden
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = "";
          if (files.length > 0) {
            onFiles(files);
          }
        }}
      />
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="gap-1.5"
        disabled={disabled}
        onClick={() => inputRef.current?.click()}
      >
        <ImagePlusIcon className="size-4" />
        {label}
      </Button>
    </>
  );
}

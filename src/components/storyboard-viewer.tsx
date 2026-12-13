"use client";

import { DoctorStoryboardFeedbackInput } from "@/components/doctor-storyboard-feedback-input";
import { PdfViewer } from "@/components/pdf-viewer";
import { StoryboardReviewPanel } from "@/components/storyboard-review-panel";
import { StoryboardSlideGallery } from "@/components/storyboard-slide-gallery";
import { VideoStoryboardFeedback } from "@/components/video-storyboard-feedback";
import { StoryboardKind, StoryboardSlideWithUrl } from "@/lib/storyboard";

interface StoryboardViewerProps {
  kind: StoryboardKind;
  slides: StoryboardSlideWithUrl[];
  /** Signed URL of the stored file (PDF or video). Unused for slide storyboards. */
  url: string | null;
  /**
   * view: read-only.
   * review: ops review — feedback is published to the ReviewProvider.
   * doctor-review: doctor magic link — feedback goes into a hidden form input.
   */
  mode: "view" | "review" | "doctor-review";
  /** Unique per storyboard version; keeps unsent video feedback on this device across refreshes. */
  feedbackDraftKey?: string;
  /** Doctor review link token, used to upload feedback images without a login. */
  doctorToken?: string;
}

function Unavailable() {
  return (
    <p className="text-sm text-muted-foreground">The storyboard could not be loaded right now.</p>
  );
}

/** Single place that decides how a storyboard (slides, PDF, or video) is displayed. */
export function StoryboardViewer({
  kind,
  slides,
  url,
  mode,
  feedbackDraftKey,
  doctorToken,
}: StoryboardViewerProps) {
  if (kind === "slides") {
    if (slides.length === 0) {
      return <Unavailable />;
    }
    if (mode === "review") {
      return <StoryboardReviewPanel slides={slides} />;
    }
    if (mode === "doctor-review") {
      return <DoctorStoryboardFeedbackInput slides={slides} />;
    }
    return <StoryboardSlideGallery slides={slides} />;
  }

  if (!url) {
    return <Unavailable />;
  }

  if (kind === "video") {
    if (mode === "view") {
      return (
        <div className="overflow-hidden rounded-lg border bg-black">
          <video
            src={url}
            controls
            playsInline
            preload="metadata"
            className="aspect-video w-full"
          />
        </div>
      );
    }
    const isDoctor = mode === "doctor-review";
    return (
      <VideoStoryboardFeedback
        // A new storyboard version (new draft key) starts with a fresh panel.
        key={feedbackDraftKey ?? url.split("?")[0]}
        url={url}
        output={isDoctor ? "input" : "context"}
        draftKey={feedbackDraftKey ?? url.split("?")[0]}
        uploadTarget={isDoctor && doctorToken ? { kind: "doctor", token: doctorToken } : { kind: "ops" }}
        showOverallComment={!isDoctor}
      />
    );
  }

  return <PdfViewer url={url} />;
}

"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { UploadIcon, AlertCircleIcon } from "lucide-react";

import { uploadStoryboardAction, uploadVideoAction } from "@/lib/actions";
import { createClient } from "@/lib/supabase/client";
import {
  FINAL_VIDEO_MAX_BYTES,
  isStoryboardVideoPath,
  STORYBOARD_VIDEO_MAX_BYTES,
  VIDEO_UPLOAD_MAX_MB,
} from "@/lib/storyboard";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

interface SignedUrlResponse {
  path?: string;
  token?: string;
  error?: string;
}

export function AdminUploadForms({ requestId }: { requestId: string }) {
  const supabase = createClient();
  const router = useRouter();
  const storyboardInputRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const [storyboardPending, startStoryboard] = useTransition();
  const [videoPending, startVideo] = useTransition();
  const [storyboardError, setStoryboardError] = useState("");
  const [videoError, setVideoError] = useState("");

  const uploadWithSignedUrl = async (
    bucket: "storyboards" | "videos",
    requestIdParam: string,
    file: File,
  ) => {
    const response = await fetch("/api/uploads/signed-url", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bucket,
        filename: file.name,
        requestId: requestIdParam,
      }),
    });

    const payload = (await response.json()) as SignedUrlResponse;
    if (!response.ok || !payload.path || !payload.token) {
      throw new Error(payload.error ?? "Could not generate upload link.");
    }

    const { error } = await supabase.storage
      .from(bucket)
      .uploadToSignedUrl(payload.path, payload.token, file);
    if (error) {
      throw new Error(error.message);
    }

    return payload.path;
  };

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <UploadIcon className="size-4" /> Upload Storyboard
          </CardTitle>
          <CardDescription>
            Upload a ZIP of slide images (one per shot), a PDF, or a storyboard video (up to
            {VIDEO_UPLOAD_MAX_MB} MB).
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              setStoryboardError("");
              const input = event.currentTarget.elements.namedItem("storyboard") as HTMLInputElement;
              const file = input.files?.[0];
              if (!file) {
                setStoryboardError("Please select a storyboard file.");
                return;
              }
              const isVideo = isStoryboardVideoPath(file.name);
              const lowerName = file.name.toLowerCase();
              if (!isVideo && !lowerName.endsWith(".zip") && !lowerName.endsWith(".pdf")) {
                setStoryboardError(
                  "Storyboard must be a ZIP of slides, a PDF, or a video (MP4, MOV, M4V, WEBM).",
                );
                return;
              }
              if (isVideo && file.size > STORYBOARD_VIDEO_MAX_BYTES) {
                setStoryboardError(
                  `Storyboard video is ${(file.size / 1024 / 1024).toFixed(1)} MB. The limit is ${VIDEO_UPLOAD_MAX_MB} MB.`,
                );
                return;
              }
              startStoryboard(async () => {
                try {
                  const storagePath = await uploadWithSignedUrl("storyboards", requestId, file);
                  const payload = new FormData();
                  payload.set("request_id", requestId);
                  payload.set("storage_path", storagePath);
                  payload.set("file_name", file.name);
                  const result = await uploadStoryboardAction(payload);
                  if (result?.error) {
                    throw new Error(result.error);
                  }
                  if (storyboardInputRef.current) {
                    storyboardInputRef.current.value = "";
                  }
                  router.refresh();
                } catch (err) {
                  setStoryboardError(
                    err instanceof Error ? err.message : "Storyboard upload failed.",
                  );
                }
              });
            }}
            className="space-y-3"
          >
            <div className="space-y-2">
              <Label htmlFor="storyboard">Storyboard file</Label>
              <Input
                ref={storyboardInputRef}
                id="storyboard"
                type="file"
                name="storyboard"
                accept=".zip,application/zip,.pdf,application/pdf,video/mp4,video/quicktime,video/webm,.mp4,.mov,.m4v,.webm"
                required
              />
            </div>
            <Button type="submit" disabled={storyboardPending} size="sm" className="w-full">
              {storyboardPending ? "Uploading..." : "Upload Storyboard"}
            </Button>
            {storyboardError ? (
              <Alert variant="destructive">
                <AlertCircleIcon />
                <AlertDescription>{storyboardError}</AlertDescription>
              </Alert>
            ) : null}
          </form>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <UploadIcon className="size-4" /> Upload Video
          </CardTitle>
          <CardDescription>
            Upload the final produced video (up to {VIDEO_UPLOAD_MAX_MB} MB).
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              setVideoError("");
              const input = event.currentTarget.elements.namedItem("video") as HTMLInputElement;
              const file = input.files?.[0];
              if (!file) {
                setVideoError("Please select a video file.");
                return;
              }
              if (file.size > FINAL_VIDEO_MAX_BYTES) {
                setVideoError(
                  `Video is ${(file.size / 1024 / 1024).toFixed(1)} MB. The limit is ${VIDEO_UPLOAD_MAX_MB} MB.`,
                );
                return;
              }
              startVideo(async () => {
                try {
                  const storagePath = await uploadWithSignedUrl("videos", requestId, file);
                  const payload = new FormData();
                  payload.set("request_id", requestId);
                  payload.set("storage_path", storagePath);
                  const result = await uploadVideoAction(payload);
                  if (result?.error) {
                    throw new Error(result.error);
                  }
                  if (videoInputRef.current) {
                    videoInputRef.current.value = "";
                  }
                  router.refresh();
                } catch (err) {
                  setVideoError(err instanceof Error ? err.message : "Video upload failed.");
                }
              });
            }}
            className="space-y-3"
          >
            <div className="space-y-2">
              <Label htmlFor="video">Video File</Label>
              <Input
                ref={videoInputRef}
                id="video"
                type="file"
                name="video"
                accept="video/*"
                required
              />
            </div>
            <Button type="submit" disabled={videoPending} size="sm" className="w-full">
              {videoPending ? "Uploading..." : "Upload Video"}
            </Button>
            {videoError ? (
              <Alert variant="destructive">
                <AlertCircleIcon />
                <AlertDescription>{videoError}</AlertDescription>
              </Alert>
            ) : null}
          </form>
        </CardContent>
      </Card>
    </div>
  );
}

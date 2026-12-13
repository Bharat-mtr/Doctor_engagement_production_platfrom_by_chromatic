"use client";

import { uploadRequestAsset } from "@/lib/upload-request-asset";

/** Who is uploading: a logged-in ops user, or a doctor using their review link. */
export type FeedbackUploadTarget = { kind: "ops" } | { kind: "doctor"; token: string };

const MAX_DIMENSION = 2000;
const JPEG_QUALITY = 0.85;

/**
 * Shrinks large photos (phone cameras are often 5–15 MB) to at most 2000px on the
 * longest side as a JPEG. Falls back to the original file if the browser can't decode it.
 */
async function shrinkImage(file: File): Promise<File> {
  if (!file.type.startsWith("image/") || file.type === "image/gif") {
    return file;
  }

  try {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_DIMENSION / Math.max(bitmap.width, bitmap.height));
    if (scale === 1 && file.size < 1_500_000) {
      bitmap.close();
      return file;
    }

    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    const context = canvas.getContext("2d");
    if (!context) {
      bitmap.close();
      return file;
    }
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();

    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", JPEG_QUALITY),
    );
    if (!blob) {
      return file;
    }
    const baseName = file.name.replace(/\.[^.]+$/, "") || "image";
    return new File([blob], `${baseName}.jpg`, { type: "image/jpeg" });
  } catch {
    return file;
  }
}

/** Uploads one feedback image and returns its storage path in `request-assets`. */
export async function uploadFeedbackImage(file: File, target: FeedbackUploadTarget) {
  const image = await shrinkImage(file);

  if (target.kind === "ops") {
    return uploadRequestAsset(image, "storyboard-feedback", "image");
  }

  const form = new FormData();
  form.set("token", target.token);
  form.set("file", image);

  let response: Response;
  try {
    response = await fetch("/api/doctor-storyboard-review/upload", { method: "POST", body: form });
  } catch {
    throw new Error("Network error. Check your connection and try again.");
  }

  const payload = (await response.json().catch(() => ({}))) as { path?: string; error?: string };
  if (!response.ok || !payload.path) {
    throw new Error(payload.error ?? "Upload failed. Please try again.");
  }
  return payload.path;
}

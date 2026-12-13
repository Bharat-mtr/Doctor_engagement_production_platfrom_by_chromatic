import { NextResponse } from "next/server";

import { hashDoctorReviewToken, isDoctorReviewExpired } from "@/lib/doctor-review";
import { isAllowedPhoto, photoStorageFormat, PHOTO_FORMATS_LABEL } from "@/lib/photo-formats";
import { createAdminClient } from "@/lib/supabase/admin";
import { DoctorStoryboardReviewSessionRow } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 60;

/** Images are shrunk in the browser before upload, so this is a generous ceiling. */
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;

/**
 * Lets a doctor attach images to storyboard feedback from their review link.
 * The doctor has no login, so the active, unexpired review link is the permission.
 */
export async function POST(request: Request) {
  const form = await request.formData();
  const token = String(form.get("token") ?? "").trim();
  const file = form.get("file");

  if (!token) {
    return NextResponse.json({ error: "This review link is invalid." }, { status: 401 });
  }

  if (!file || typeof file === "string" || typeof file.arrayBuffer !== "function") {
    return NextResponse.json({ error: "Choose an image to upload." }, { status: 400 });
  }

  if (!isAllowedPhoto(file)) {
    return NextResponse.json(
      { error: `Only photos can be attached (${PHOTO_FORMATS_LABEL}).` },
      { status: 415 },
    );
  }

  if (file.size <= 0) {
    return NextResponse.json({ error: "That image is empty." }, { status: 400 });
  }

  if (file.size > MAX_UPLOAD_BYTES) {
    return NextResponse.json({ error: "That image is too large." }, { status: 413 });
  }

  const adminClient = createAdminClient();
  const { data: session } = await adminClient
    .from("doctor_storyboard_review_sessions")
    .select("*")
    .eq("token_hash", hashDoctorReviewToken(token))
    .maybeSingle<DoctorStoryboardReviewSessionRow>();

  if (!session || session.status !== "active" || isDoctorReviewExpired(session)) {
    return NextResponse.json(
      { error: "This review link is no longer active." },
      { status: 403 },
    );
  }

  const { data: reviewedRequest } = await adminClient
    .from("requests")
    .select("company_id")
    .eq("id", session.request_id)
    .maybeSingle<{ company_id: string }>();

  if (!reviewedRequest) {
    return NextResponse.json({ error: "This review link is invalid." }, { status: 404 });
  }

  const { extension, contentType } = photoStorageFormat(file);
  const storagePath = `${reviewedRequest.company_id}/storyboard-feedback/${session.request_id}/${Date.now()}-${crypto.randomUUID()}.${extension}`;

  const { error } = await adminClient.storage
    .from("request-assets")
    .upload(storagePath, Buffer.from(await file.arrayBuffer()), {
      contentType,
      upsert: false,
    });

  if (error) {
    console.error("doctor feedback image upload failed", error.message);
    return NextResponse.json({ error: "Upload failed. Please try again." }, { status: 500 });
  }

  return NextResponse.json({ path: storagePath });
}

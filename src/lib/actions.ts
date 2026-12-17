"use server";

import JSZip from "jszip";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { isVideoDuration } from "@/config/video-duration";
import {
  MAX_ADDITIONAL_REFERENCE_PHOTOS,
  normalizeAdditionalReferencePhotosInput,
} from "@/lib/additional-reference-photos";
import { REQUEST_STATUSES } from "@/lib/constants";
import { notifyAdminsForRequest, sendPushNotifications } from "@/lib/push-notifications";
import { parseSupportingPhotos } from "@/lib/supporting-photos";
import {
  completenessInputFromSavedRequest,
  describeMissingItems,
  findMissingRecommendedPhotos,
  findMissingRequiredItems,
  type MissingItem,
  type RecommendedPhotoGap,
} from "@/lib/request-completeness";
import {
  areSelectionsValidForStoryboard,
  buildStoryboardRevisionSummary,
  isStoryboardVideoPath,
  parseStoryboardSelectionsJson,
  StoryboardRevisionSelection,
  StoryboardSlide,
  FeedbackAttachment,
  parseOverallAttachmentsJson,
  collectFeedbackAttachments,
  areAttachmentPathsAllowed,
  StoredRevisionFeedback,
} from "@/lib/storyboard";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { trackStaffEvent } from "@/lib/analytics";
import { JsonRecord, RequestStatus } from "@/lib/types";

function safeFileName(fileName: string) {
  return fileName.toLowerCase().replace(/[^a-z0-9.\-_]/g, "-");
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const STORYBOARD_ARCHIVE_MAX_BYTES = 40 * 1024 * 1024;
const STORYBOARD_SLIDE_MAX_COUNT = 50;
const STORYBOARD_ALLOWED_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);

function getFileExtension(fileName: string) {
  const normalized = fileName.toLowerCase();
  const lastDot = normalized.lastIndexOf(".");
  return lastDot >= 0 ? normalized.slice(lastDot) : "";
}

function getStoryboardContentType(fileName: string) {
  switch (getFileExtension(fileName)) {
    case ".png":
      return "image/png";
    case ".jpg":
    case ".jpeg":
      return "image/jpeg";
    case ".webp":
      return "image/webp";
    case ".zip":
      return "application/zip";
    case ".pdf":
      return "application/pdf";
    case ".mp4":
    case ".m4v":
      return "video/mp4";
    case ".mov":
      return "video/quicktime";
    case ".webm":
      return "video/webm";
    default:
      return "application/octet-stream";
  }
}

function isZipStoryboardFile(fileName: string, mimeType: string | undefined) {
  return getFileExtension(fileName) === ".zip" || mimeType === "application/zip";
}

async function extractStoryboardSlidesFromArchive(
  archiveBuffer: Buffer,
  requestId: string,
  version: number,
  supabase: Awaited<ReturnType<typeof createClient>>,
) {
  const archive = await JSZip.loadAsync(archiveBuffer);
  const entries = Object.values(archive.files)
    .filter((entry) => !entry.dir)
    .filter((entry) => {
      const normalized = entry.name.replace(/\\/g, "/");
      const baseName = normalized.split("/").pop() ?? normalized;
      if (!baseName || baseName === ".DS_Store") {
        return false;
      }
      if (normalized.startsWith("__MACOSX/")) {
        return false;
      }
      return STORYBOARD_ALLOWED_EXTENSIONS.has(getFileExtension(baseName));
    })
    .sort((a, b) =>
      a.name.localeCompare(b.name, undefined, {
        numeric: true,
        sensitivity: "base",
      }),
    );

  if (entries.length === 0) {
    throw new Error("The ZIP does not contain any supported storyboard images.");
  }

  if (entries.length > STORYBOARD_SLIDE_MAX_COUNT) {
    throw new Error(`Storyboard ZIP can include up to ${STORYBOARD_SLIDE_MAX_COUNT} slides.`);
  }

  const slides: StoryboardSlide[] = [];

  for (const [index, entry] of entries.entries()) {
    const fileName = entry.name.replace(/\\/g, "/").split("/").pop() ?? `shot-${index + 1}.png`;
    const safeName = safeFileName(fileName);
    const outputPath = `${requestId}/v${version}/slides/${String(index + 1).padStart(2, "0")}-${safeName}`;
    const fileBuffer = await entry.async("nodebuffer");

    const { error: uploadError } = await supabase.storage
      .from("storyboards")
      .upload(outputPath, fileBuffer, {
        contentType: getStoryboardContentType(safeName),
        upsert: false,
      });

    if (uploadError) {
      throw new Error(uploadError.message);
    }

    slides.push({
      order: index + 1,
      path: outputPath,
      label: `Shot ${index + 1}`,
    });
  }

  return slides;
}

export async function signInAction(formData: FormData) {
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");

  if (!email || !password) {
    return { error: "Username and password are required." };
  }

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({ email, password });

  if (error) {
    return { error: error.message };
  }

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { error: "Unable to load user after login." };
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single<{ role: "admin" | "ops" | "supervisor" }>();

  if (!profile) {
    return { error: "Profile not found. Ask admin to provision your account." };
  }

  await trackStaffEvent("user_signed_in", { role: profile.role }, user.id);

  const destinations: Record<string, string> = {
    admin: "/admin/dashboard",
    ops: "/dashboard",
    supervisor: "/supervisor/dashboard",
  };

  redirect(destinations[profile.role] ?? "/login");
}

export async function signOutAction() {
  const supabase = await createClient();
  await trackStaffEvent("user_signed_out");
  await supabase.auth.signOut();
  redirect("/login");
}

function buildRequestFormData(formData: FormData) {
  const data: JsonRecord = {};
  for (const [key, value] of formData.entries()) {
    if (key.startsWith("field_")) {
      const fieldKey = key.replace("field_", "");
      data[fieldKey] = String(value);
    }
  }

  const rawAssetPaths = String(formData.get("asset_paths_json") ?? "").trim();
  if (rawAssetPaths) {
    try {
      const parsed = JSON.parse(rawAssetPaths);
      if (Array.isArray(parsed)) {
        data.asset_paths = parsed.filter((entry) => typeof entry === "string");
      }
    } catch (error) {
      console.error("Invalid asset_paths_json", error);
    }
  }

  const youngPhotoPath = String(formData.get("young_photo_path") ?? "").trim();
  if (youngPhotoPath) {
    data.young_photo_path = youngPhotoPath;
  }

  const currentPhotoPath = String(formData.get("current_photo_path") ?? "").trim();
  if (currentPhotoPath) {
    data.current_photo_path = currentPhotoPath;
  }

  const journeyAudioPath = String(formData.get("journey_audio_path") ?? "").trim();
  if (journeyAudioPath) {
    data.journey_audio_path = journeyAudioPath;
  }

  const rawAdditionalRef = String(formData.get("additional_reference_photos_json") ?? "").trim();
  let additionalReferencePhotos = normalizeAdditionalReferencePhotosInput(undefined);
  if (rawAdditionalRef) {
    try {
      const parsed = JSON.parse(rawAdditionalRef);
      additionalReferencePhotos = normalizeAdditionalReferencePhotosInput(parsed);
    } catch (error) {
      console.error("Invalid additional_reference_photos_json", error);
    }
  }
  data.additional_reference_photos = additionalReferencePhotos;

  const rawSupportingPhotos = String(formData.get("supporting_photos_json") ?? "").trim();
  let supportingPhotos = parseSupportingPhotos(undefined);
  if (rawSupportingPhotos) {
    try {
      supportingPhotos = parseSupportingPhotos(JSON.parse(rawSupportingPhotos));
    } catch (error) {
      console.error("Invalid supporting_photos_json", error);
    }
  }
  data.supporting_photos = supportingPhotos;

  return data;
}

const ALLOWED_DOCTOR_TYPES = new Set(["KOL", "KBL", "General"]);

function completenessInputFor(doctorName: string, data: JsonRecord) {
  return completenessInputFromSavedRequest(
    doctorName,
    data,
    parseSupportingPhotos(data.supporting_photos),
  );
}

function validateFinalRequestSubmission(doctorName: string, data: JsonRecord) {
  // Missing required answers and photos: the same check the form and draft page use.
  const missing = findMissingRequiredItems(completenessInputFor(doctorName, data));
  if (missing.length > 0) {
    return describeMissingItems(missing);
  }

  const doctorType =
    typeof data.doctor_type === "string" ? String(data.doctor_type).trim() : "";
  if (!ALLOWED_DOCTOR_TYPES.has(doctorType)) {
    return "Please select a valid doctor type.";
  }

  if (!isVideoDuration(data.video_duration)) {
    return "Please select the video duration.";
  }

  const extras = Array.isArray(data.additional_reference_photos)
    ? data.additional_reference_photos
    : [];
  if (extras.length > MAX_ADDITIONAL_REFERENCE_PHOTOS) {
    return `You can add at most ${MAX_ADDITIONAL_REFERENCE_PHOTOS} optional reference photos (5 total including younger and current).`;
  }
  for (let i = 0; i < extras.length; i += 1) {
    const row = extras[i] as { path?: unknown; age?: unknown };
    if (!row || typeof row !== "object") {
      return "Optional reference photos must include an age and image for each entry.";
    }
    const path = typeof row.path === "string" ? row.path.trim() : "";
    const age = typeof row.age === "string" ? row.age.trim() : "";
    if (!path || !age) {
      return "Each optional reference photo needs an age and an image.";
    }
  }

  return "";
}

type UpsertRequestActionResult = {
  redirectTo: string;
};

async function upsertRequestAction(
  formData: FormData,
  status: "draft" | "form_submitted",
): Promise<UpsertRequestActionResult> {
  const doctorName = String(formData.get("doctor_name") ?? "").trim();
  if (!doctorName) {
    throw new Error("Please enter the doctor's full name.");
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return { redirectTo: "/login" };
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("company_id,role")
    .eq("id", user.id)
    .single<{ company_id: string | null; role: string }>();

  if (!profile?.company_id || profile.role === "supervisor") {
    return { redirectTo: "/dashboard" };
  }

  const data = buildRequestFormData(formData);
  if (status === "form_submitted") {
    const validationError = validateFinalRequestSubmission(doctorName, data);
    if (validationError) {
      throw new Error(validationError);
    }
  }

  const adminClient = createAdminClient();
  let requestId = String(formData.get("request_id") ?? "").trim();
  const rawClientRequestId = String(formData.get("client_request_id") ?? "").trim();
  const clientRequestId = UUID_PATTERN.test(rawClientRequestId) ? rawClientRequestId : "";
  const alreadySavedRedirect = (id: string) => ({
    redirectTo: status === "draft" ? `/requests/${id}?saved=1` : "/dashboard",
  });

  if (!requestId && clientRequestId) {
    const { data: priorAttempt } = await adminClient
      .from("requests")
      .select("id,created_by,status")
      .eq("id", clientRequestId)
      .maybeSingle<{ id: string; created_by: string; status: RequestStatus }>();

    if (priorAttempt) {
      if (priorAttempt.created_by !== user.id) {
        throw new Error("Only your own drafts can be updated.");
      }
      if (priorAttempt.status !== "draft") {
        return alreadySavedRedirect(priorAttempt.id);
      }
      requestId = priorAttempt.id;
    }
  }

  let savedRequestId = requestId;
  let isResubmit = false;

  if (requestId) {
    const { data: existingRequest } = await adminClient
      .from("requests")
      .select("id,created_by,status,admin_rejected_at")
      .eq("id", requestId)
      .maybeSingle<{
        id: string;
        created_by: string;
        status: RequestStatus;
        admin_rejected_at: string | null;
      }>();

    if (!existingRequest || existingRequest.created_by !== user.id || existingRequest.status !== "draft") {
      throw new Error("Only your own drafts can be updated.");
    }

    isResubmit = Boolean(existingRequest.admin_rejected_at);

    const { error } = await adminClient
      .from("requests")
      .update({
        doctor_name: doctorName,
        status,
        form_data: data,
        form_submitted_at:
          status === "form_submitted" ? new Date().toISOString() : null,
        ...(status === "form_submitted"
          ? { admin_rejection_reason: null, admin_rejected_at: null }
          : {}),
      })
      .eq("id", requestId);

    if (error) {
      console.error(error.message);
      throw new Error(error.message);
    }
  } else {
    const { data: insertedRequest, error } = await adminClient
      .from("requests")
      .insert({
        ...(clientRequestId ? { id: clientRequestId } : {}),
        doctor_name: doctorName,
        company_id: profile.company_id,
        created_by: user.id,
        status,
        form_data: data,
        form_submitted_at:
          status === "form_submitted" ? new Date().toISOString() : null,
      })
      .select("id")
      .single<{ id: string }>();

    if (error?.code === "23505" && clientRequestId) {
      return alreadySavedRedirect(clientRequestId);
    }

    if (error || !insertedRequest) {
      console.error(error?.message ?? "Failed to save request.");
      throw new Error(error?.message ?? "Failed to save request.");
    }

    savedRequestId = insertedRequest.id;
  }

  if (status === "form_submitted" && savedRequestId) {
    await afterRequestSubmitted({
      requestId: savedRequestId,
      doctorName,
      isResubmit,
      companyId: profile.company_id,
      userId: user.id,
      isNew: !requestId,
      missingRecommendedPhotos: findMissingRecommendedPhotos(completenessInputFor(doctorName, data)),
      source: "form",
    });
    return { redirectTo: "/dashboard" };
  }

  revalidatePath("/dashboard");
  if (savedRequestId) {
    revalidatePath(`/requests/${savedRequestId}`);
  }

  await trackStaffEvent(
    "request_draft_saved",
    { request_id: savedRequestId, company_id: profile.company_id, is_new: !requestId },
    user.id,
  );

  // ?saved=1 makes the draft page show the "Saved, but NOT submitted" popup once.
  return {
    redirectTo: savedRequestId ? `/requests/${savedRequestId}?saved=1` : "/dashboard",
  };
}

/**
 * Everything that happens once a request moves from draft to submitted, whether it was
 * submitted from the form or with "Submit now" on the draft page.
 */
async function afterRequestSubmitted({
  requestId,
  doctorName,
  isResubmit,
  companyId,
  userId,
  isNew,
  missingRecommendedPhotos,
  source,
}: {
  requestId: string;
  doctorName: string;
  isResubmit: boolean;
  companyId: string;
  userId: string;
  isNew: boolean;
  missingRecommendedPhotos: RecommendedPhotoGap[];
  source: "form" | "draft_page";
}) {
  const adminClient = createAdminClient();
  await adminClient
    .from("doctor_review_sessions")
    .update({ status: "revoked" })
    .eq("request_id", requestId)
    .eq("status", "active");

  revalidatePath("/dashboard");
  revalidatePath(`/requests/${requestId}`);

  await notifyAdminsForRequest(requestId, {
    title: isResubmit ? "Brief Resubmitted" : "New Request Submitted",
    body: isResubmit
      ? `${doctorName} updated the brief after your feedback. Review and continue intake.`
      : `${doctorName} is ready for production intake. Review the submitted brief now.`,
    tag: `request-submitted-${requestId}`,
  });

  await trackStaffEvent(
    isResubmit ? "request_resubmitted" : "request_submitted",
    {
      request_id: requestId,
      company_id: companyId,
      is_new: isNew,
      source,
      missing_recommended_photos: missingRecommendedPhotos.map((gap) => gap.fieldKey).join(","),
      missing_recommended_photo_count: missingRecommendedPhotos.length,
    },
    userId,
  );
}

export type SubmitDraftResult =
  | { status: "submitted"; redirectTo: string }
  | { status: "missing"; missing: MissingItem[] }
  | { status: "photo_warning"; gaps: RecommendedPhotoGap[] }
  | { status: "error"; message: string };

/**
 * "Submit now" on the draft page: submits a saved draft without opening the form.
 * Returns what is missing instead when the draft is not complete, and the recommended-photo
 * gaps when the MR has not yet confirmed "Submit anyway".
 */
export async function submitDraftAction(
  requestId: string,
  options: { acceptMissingPhotos?: boolean } = {},
): Promise<SubmitDraftResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return { status: "error", message: "Please sign in again." };
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("company_id,role")
    .eq("id", user.id)
    .single<{ company_id: string | null; role: string }>();
  if (!profile?.company_id || profile.role === "supervisor") {
    return { status: "error", message: "You can't submit this request." };
  }

  const adminClient = createAdminClient();
  const { data: draft } = await adminClient
    .from("requests")
    .select("id,created_by,status,doctor_name,form_data,admin_rejected_at")
    .eq("id", requestId)
    .maybeSingle<{
      id: string;
      created_by: string;
      status: RequestStatus;
      doctor_name: string;
      form_data: JsonRecord;
      admin_rejected_at: string | null;
    }>();

  if (!draft || draft.created_by !== user.id) {
    return { status: "error", message: "Only your own drafts can be submitted." };
  }
  if (draft.status !== "draft") {
    return { status: "submitted", redirectTo: "/dashboard" };
  }

  const data = draft.form_data ?? {};
  const input = completenessInputFor(draft.doctor_name, data);
  const missing = findMissingRequiredItems(input);
  if (missing.length > 0) {
    return { status: "missing", missing };
  }

  const validationError = validateFinalRequestSubmission(draft.doctor_name, data);
  if (validationError) {
    return { status: "error", message: validationError };
  }

  const gaps = findMissingRecommendedPhotos(input);
  if (gaps.length > 0 && !options.acceptMissingPhotos) {
    return { status: "photo_warning", gaps };
  }

  // Only move it if it is still a draft, so a double tap can't submit twice.
  const { data: updated, error } = await adminClient
    .from("requests")
    .update({
      status: "form_submitted",
      form_submitted_at: new Date().toISOString(),
      admin_rejection_reason: null,
      admin_rejected_at: null,
    })
    .eq("id", requestId)
    .eq("status", "draft")
    .select("id");

  if (error) {
    console.error(error.message);
    return { status: "error", message: "Couldn't submit. Please try again." };
  }
  if (!updated || updated.length === 0) {
    return { status: "submitted", redirectTo: "/dashboard" };
  }

  await afterRequestSubmitted({
    requestId,
    doctorName: draft.doctor_name,
    isResubmit: Boolean(draft.admin_rejected_at),
    companyId: profile.company_id,
    userId: user.id,
    isNew: false,
    missingRecommendedPhotos: gaps,
    source: "draft_page",
  });

  return { status: "submitted", redirectTo: "/dashboard" };
}

export async function saveRequestDraftAction(formData: FormData) {
  return upsertRequestAction(formData, "draft");
}

export async function submitRequestAction(formData: FormData) {
  return upsertRequestAction(formData, "form_submitted");
}

export async function createRequestAction(formData: FormData) {
  return submitRequestAction(formData);
}

export async function addCommentAction(formData: FormData) {
  const requestId = String(formData.get("request_id") ?? "");
  const comment = String(formData.get("comment") ?? "").trim();
  if (!requestId || !comment) {
    return;
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/login");
  }

  const { data: userProfile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single<{ role: string }>();
  if (userProfile?.role === "supervisor") {
    return;
  }

  const { data: request } = await supabase
    .from("requests")
    .select("status")
    .eq("id", requestId)
    .maybeSingle<{ status: RequestStatus }>();

  const isCommentWindowOpen =
    request?.status === "storyboard_review" || request?.status === "changes_requested";

  if (!request || !isCommentWindowOpen) {
    return;
  }

  const { error } = await supabase.from("storyboard_comments").insert({
    request_id: requestId,
    user_id: user.id,
    comment,
  });

  if (error) {
    console.error(error.message);
    return;
  }

  await trackStaffEvent("comment_added", { request_id: requestId }, user.id);

  revalidatePath(`/requests/${requestId}`);
  revalidatePath(`/admin/requests/${requestId}`);
  revalidatePath(`/supervisor/requests/${requestId}`);
}

export type StoryboardDecisionResult = { ok: true } | { ok: false; error: string };

/**
 * Sends a storyboard back for revision and says whether it worked.
 * The request is claimed first (status + revision count must still match), so a double tap
 * or two open tabs can't send the same revision twice.
 */
export async function sendStoryboardRevision(
  formData: FormData,
): Promise<StoryboardDecisionResult> {
  const requestId = String(formData.get("request_id") ?? "");
  const selectionsJson = String(formData.get("selections_json") ?? "").trim();
  const overallComment = String(formData.get("overall_comment") ?? "").trim();
  const overallAttachmentsJson = String(formData.get("overall_attachments_json") ?? "").trim();
  const feedbackSource = formData.get("feedback_source") === "doctor" ? "doctor" : "ops";
  if (!requestId) {
    return { ok: false, error: "Missing request." };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/login");
  }

  const { data: actorProfile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single<{ role: string }>();
  if (actorProfile?.role === "supervisor") {
    return { ok: false, error: "Supervisors can't request revisions." };
  }

  const { data: request } = await supabase
    .from("requests")
    .select("status,doctor_name,company_id,storyboard_revision_count,max_storyboard_revisions")
    .eq("id", requestId)
    .maybeSingle<{
      status: RequestStatus;
      doctor_name: string;
      company_id: string;
      storyboard_revision_count: number;
      max_storyboard_revisions: number;
    }>();

  if (!request) {
    return { ok: false, error: "Request not found." };
  }
  if (request.status !== "storyboard_review") {
    return {
      ok: false,
      error: "This storyboard is no longer waiting for review (it was already sent back or approved).",
    };
  }

  let selections: StoryboardRevisionSelection[] = [];
  let overallAttachments: FeedbackAttachment[] = [];
  try {
    selections = parseStoryboardSelectionsJson(selectionsJson);
    overallAttachments = parseOverallAttachmentsJson(overallAttachmentsJson);
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "The feedback couldn't be read.",
    };
  }
  const hasStructuredSelections = selections.length > 0;
  const attachments = collectFeedbackAttachments(selections, overallAttachments);
  if (!areAttachmentPathsAllowed(attachments, request.company_id)) {
    return { ok: false, error: "Some photos couldn't be attached. Please re-add them." };
  }

  if (selectionsJson && !hasStructuredSelections) {
    return { ok: false, error: "The feedback couldn't be read." };
  }

  const { data: latestStoryboard } = await supabase
    .from("storyboards")
    .select("version,slides,storage_path")
    .eq("request_id", requestId)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle<{ version: number; slides: StoryboardSlide[] | null; storage_path: string | null }>();

  if (
    hasStructuredSelections &&
    (!latestStoryboard || !areSelectionsValidForStoryboard(selections, latestStoryboard))
  ) {
    return {
      ok: false,
      error: "The feedback doesn't match the latest storyboard. Refresh the page and try again.",
    };
  }

  const nextRevisionCount = request.storyboard_revision_count + 1;
  if (nextRevisionCount > request.max_storyboard_revisions) {
    return {
      ok: false,
      error: `All ${request.max_storyboard_revisions} revision${request.max_storyboard_revisions === 1 ? "" : "s"} for this request are used up. Only approval is possible now.`,
    };
  }

  // Claim the revision. If another tap or tab got here first, this matches no row.
  const { data: claimed, error: claimError } = await supabase
    .from("requests")
    .update({
      status: "changes_requested",
      storyboard_revision_count: nextRevisionCount,
    })
    .eq("id", requestId)
    .eq("status", "storyboard_review")
    .eq("storyboard_revision_count", request.storyboard_revision_count)
    .select("id")
    .maybeSingle<{ id: string }>();

  if (claimError) {
    console.error(claimError.message);
    return { ok: false, error: "The revision couldn't be sent. Please try again." };
  }
  if (!claimed) {
    return { ok: false, error: "This revision was already sent." };
  }

  if (hasStructuredSelections || overallComment || overallAttachments.length > 0) {
    const comment = [
      feedbackSource === "doctor" ? "From the doctor's review link." : "",
      hasStructuredSelections ? buildStoryboardRevisionSummary(selections) : "",
      overallComment ? `Overall feedback:\n${overallComment}` : "",
      overallAttachments.length > 0
        ? `(${overallAttachments.length} overall image${overallAttachments.length === 1 ? "" : "s"} attached)`
        : "",
    ]
      .filter(Boolean)
      .join("\n\n");

    const feedback: StoredRevisionFeedback = {
      kind: "storyboard_revision",
      source: feedbackSource,
      storyboard_version: latestStoryboard?.version ?? null,
      revision_number: nextRevisionCount,
      selections,
      overall_comment: overallComment,
      overall_attachments: overallAttachments,
    };
    const baseRow = {
      request_id: requestId,
      user_id: user.id,
      comment,
      // Only sent when there are images, so revisions still work before the attachments column exists.
      ...(attachments.length > 0 ? { attachments } : {}),
    };

    let { error: commentError } = await supabase
      .from("storyboard_comments")
      .insert({ ...baseRow, feedback });
    if (commentError && /feedback/i.test(commentError.message)) {
      // The `feedback` column isn't there yet (SQL not run): save the comment without it.
      ({ error: commentError } = await supabase.from("storyboard_comments").insert(baseRow));
    }

    if (commentError) {
      console.error(commentError.message);
      // Undo the claim so the feedback isn't lost and the revision isn't used up.
      await supabase
        .from("requests")
        .update({
          status: "storyboard_review",
          storyboard_revision_count: request.storyboard_revision_count,
        })
        .eq("id", requestId)
        .eq("status", "changes_requested")
        .eq("storyboard_revision_count", nextRevisionCount);
      return {
        ok: false,
        error: "The feedback couldn't be saved, so nothing was sent. Please try again.",
      };
    }
  }

  await trackStaffEvent(
    "storyboard_revision_requested",
    {
      request_id: requestId,
      company_id: request.company_id,
      revision_number: nextRevisionCount,
      feedback_source: feedbackSource,
    },
    user.id,
  );

  await notifyAdminsForRequest(requestId, {
    title: "Storyboard Revision Needed",
    body: `Upload an updated storyboard for ${request.doctor_name}. Revision ${nextRevisionCount} of ${request.max_storyboard_revisions}.`,
    tag: `storyboard-revision-${requestId}`,
  });

  revalidatePath(`/requests/${requestId}`);
  revalidatePath(`/admin/requests/${requestId}`);
  revalidatePath(`/supervisor/requests/${requestId}`);
  return { ok: true };
}

export async function requestStoryboardRevisionAction(formData: FormData) {
  await sendStoryboardRevision(formData);
}

/** Approves the storyboard and says whether it worked. */
export async function sendStoryboardApproval(
  formData: FormData,
): Promise<StoryboardDecisionResult> {
  const requestId = String(formData.get("request_id") ?? "");
  const feedbackSource = formData.get("feedback_source") === "doctor" ? "doctor" : "ops";
  if (!requestId) {
    return { ok: false, error: "Missing request." };
  }

  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/login");
  }
  const { data: approverProfile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single<{ role: string }>();
  if (approverProfile?.role === "supervisor") {
    return { ok: false, error: "Supervisors can't approve storyboards." };
  }

  const { data: approvedRequest } = await supabase
    .from("requests")
    .update({ status: "storyboard_approved" })
    .eq("id", requestId)
    .eq("status", "storyboard_review")
    .select("doctor_name")
    .maybeSingle<{ doctor_name: string }>();

  if (!approvedRequest) {
    return {
      ok: false,
      error: "This storyboard is no longer waiting for review (it was already sent back or approved).",
    };
  }

  await trackStaffEvent(
    "storyboard_approved",
    { request_id: requestId, feedback_source: feedbackSource },
    user.id,
  );

  await notifyAdminsForRequest(requestId, {
    title: "Ready for Video Production",
    body: `The storyboard for ${approvedRequest.doctor_name} is approved. Produce and upload the final video.`,
    tag: `storyboard-approved-${requestId}`,
  });

  revalidatePath(`/requests/${requestId}`);
  revalidatePath(`/admin/requests/${requestId}`);
  revalidatePath(`/supervisor/requests/${requestId}`);
  return { ok: true };
}

export async function approveStoryboardAction(formData: FormData) {
  await sendStoryboardApproval(formData);
}

export async function updateRequestStatusAction(formData: FormData) {
  const requestId = String(formData.get("request_id") ?? "");
  const status = String(formData.get("status") ?? "") as RequestStatus;

  if (!requestId || !REQUEST_STATUSES.includes(status)) {
    return;
  }

  const supabase = await createClient();
  const patch: {
    status: RequestStatus;
    admin_rejection_reason?: null;
    admin_rejected_at?: null;
  } = { status };
  if (status !== "draft") {
    patch.admin_rejection_reason = null;
    patch.admin_rejected_at = null;
  }

  const { error } = await supabase.from("requests").update(patch).eq("id", requestId);

  if (error) {
    console.error(error.message);
    return;
  }

  await trackStaffEvent("request_status_changed", { request_id: requestId, status });

  revalidatePath("/admin/dashboard");
  revalidatePath(`/admin/requests/${requestId}`);
  revalidatePath(`/requests/${requestId}`);
  revalidatePath(`/supervisor/requests/${requestId}`);
}

const ADMIN_REJECTION_REASON_MAX_LEN = 4000;

export async function adminRejectRequestToDraftAction(formData: FormData) {
  const requestId = String(formData.get("request_id") ?? "").trim();
  const reasonRaw = String(formData.get("rejection_reason") ?? "");
  const reason = reasonRaw.trim();

  if (!requestId || !reason) {
    return;
  }

  if (reason.length > ADMIN_REJECTION_REASON_MAX_LEN) {
    return;
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/login");
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single<{ role: string }>();

  if (profile?.role !== "admin") {
    return;
  }

  const adminClient = createAdminClient();
  const { data: requestRow } = await adminClient
    .from("requests")
    .select("id,status,created_by,doctor_name")
    .eq("id", requestId)
    .maybeSingle<{
      id: string;
      status: RequestStatus;
      created_by: string;
      doctor_name: string;
    }>();

  if (!requestRow || requestRow.status === "draft") {
    return;
  }

  const rejectedAt = new Date().toISOString();
  const { error } = await adminClient
    .from("requests")
    .update({
      status: "draft",
      form_submitted_at: null,
      admin_rejection_reason: reason,
      admin_rejected_at: rejectedAt,
    })
    .eq("id", requestId)
    .neq("status", "draft");

  if (error) {
    console.error(error.message);
    return;
  }

  await adminClient
    .from("doctor_review_sessions")
    .update({ status: "revoked" })
    .eq("request_id", requestId)
    .eq("status", "active");

  await adminClient
    .from("doctor_storyboard_review_sessions")
    .update({ status: "revoked" })
    .eq("request_id", requestId)
    .eq("status", "active");

  revalidatePath("/dashboard");
  revalidatePath("/admin/dashboard");
  revalidatePath(`/admin/requests/${requestId}`);
  revalidatePath(`/requests/${requestId}`);
  revalidatePath(`/requests/${requestId}/edit`);
  revalidatePath(`/supervisor/requests/${requestId}`);

  await trackStaffEvent(
    "request_rejected_to_draft",
    { request_id: requestId, previous_status: requestRow.status },
    user.id,
  );

  const summary =
    reason.length > 140 ? `${reason.slice(0, 137).trimEnd()}…` : reason;
  await sendPushNotifications(
    { userIds: [requestRow.created_by] },
    {
      title: "Request returned to draft",
      body: `Admin feedback: ${summary || "Please review and resubmit."}`,
      urlsByRole: {
        ops: `/requests/${requestId}`,
      },
      tag: `request-rejected-draft-${requestId}`,
    },
  );
}

export async function uploadStoryboardAction(formData: FormData) {
  const requestId = String(formData.get("request_id") ?? "");
  const fileName = String(formData.get("file_name") ?? "").trim();
  const providedPath = String(formData.get("storage_path") ?? "").trim();
  const storyboardFile = formData.get("storyboard");
  const legacyPdfFile = formData.get("pdf");
  const file = storyboardFile instanceof File ? storyboardFile : legacyPdfFile;
  if (!requestId || (!providedPath && (!(file instanceof File) || file.size === 0))) {
    return { error: "Request and storyboard file are required." };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/login");
  }

  const { data: requestDetails } = await supabase
    .from("requests")
    .select("doctor_name,created_by,company_id")
    .eq("id", requestId)
    .maybeSingle<{ doctor_name: string; created_by: string; company_id: string }>();

  const { data: latest } = await supabase
    .from("storyboards")
    .select("version")
    .eq("request_id", requestId)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle<{ version: number }>();

  const nextVersion = (latest?.version ?? 0) + 1;
  let filePath = providedPath;
  const uploadName =
    fileName || (file instanceof File ? file.name : providedPath.split("/").pop() ?? "");

  const uploadExtension = getFileExtension(uploadName);
  if (
    uploadExtension !== ".zip" &&
    uploadExtension !== ".pdf" &&
    !isStoryboardVideoPath(uploadName)
  ) {
    return { error: "Storyboard must be a ZIP of slides, a PDF, or a video (MP4, MOV, M4V, WEBM)." };
  }

  let slides: StoryboardSlide[] | null = null;

  try {
    if (!filePath) {
      if (!(file instanceof File)) {
        return { error: "Storyboard file is missing." };
      }
      filePath = `${requestId}/v${nextVersion}-${safeFileName(file.name)}`;
      const uploadedBuffer = Buffer.from(await file.arrayBuffer());
      const { error: uploadError } = await supabase.storage
        .from("storyboards")
        .upload(filePath, uploadedBuffer, {
          contentType: getStoryboardContentType(file.name),
          upsert: false,
        });

      if (uploadError) {
        console.error(uploadError.message);
        return { error: uploadError.message };
      }

      if (isZipStoryboardFile(file.name, file.type)) {
        if (uploadedBuffer.byteLength > STORYBOARD_ARCHIVE_MAX_BYTES) {
          console.error("Storyboard ZIP is too large.");
          return { error: "Storyboard ZIP is too large." };
        }
        slides = await extractStoryboardSlidesFromArchive(uploadedBuffer, requestId, nextVersion, supabase);
      }
    } else if (isZipStoryboardFile(uploadName, undefined)) {
      const { data: archiveBlob, error: downloadError } = await supabase.storage
        .from("storyboards")
        .download(filePath);

      if (downloadError || !archiveBlob) {
        console.error(downloadError?.message ?? "Could not read storyboard archive.");
        return { error: downloadError?.message ?? "Could not read storyboard archive." };
      }

      const archiveBuffer = Buffer.from(await archiveBlob.arrayBuffer());
      if (archiveBuffer.byteLength > STORYBOARD_ARCHIVE_MAX_BYTES) {
        console.error("Storyboard ZIP is too large.");
        return { error: "Storyboard ZIP is too large." };
      }

      slides = await extractStoryboardSlidesFromArchive(archiveBuffer, requestId, nextVersion, supabase);
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Storyboard extraction failed.";
    console.error(message);
    return { error: message };
  }

  const { error: insertError } = await supabase.from("storyboards").insert({
    request_id: requestId,
    storage_path: filePath,
    slides,
    version: nextVersion,
    uploaded_by: user.id,
  });

  if (insertError) {
    console.error(insertError.message);
    return { error: insertError.message };
  }

  const adminClient = createAdminClient();
  await adminClient
    .from("doctor_storyboard_review_sessions")
    .update({ status: "revoked" })
    .eq("request_id", requestId)
    .eq("status", "active");

  const { error: requestError } = await supabase
    .from("requests")
    .update({ status: "storyboard_review" })
    .eq("id", requestId);

  if (requestError) {
    console.error(requestError.message);
    return { error: requestError.message };
  }

  revalidatePath(`/admin/requests/${requestId}`);
  revalidatePath(`/requests/${requestId}`);
  revalidatePath(`/supervisor/requests/${requestId}`);

  await trackStaffEvent(
    "storyboard_uploaded",
    {
      request_id: requestId,
      company_id: requestDetails?.company_id,
      storyboard_version: nextVersion,
    },
    user.id,
  );

  if (requestDetails) {
    await sendPushNotifications(
      {
        userIds: [requestDetails.created_by],
        companyId: requestDetails.company_id,
        roles: ["supervisor"],
      },
      {
        title: "Storyboard Ready for Review",
        body: `The storyboard for ${requestDetails.doctor_name} is ready. Review it and share it with the doctor if needed.`,
        urlsByRole: {
          ops: `/requests/${requestId}`,
          supervisor: `/supervisor/requests/${requestId}`,
        },
        tag: `storyboard-ready-${requestId}`,
      },
    );
  }

  return { success: true };
}

export async function uploadVideoAction(formData: FormData) {
  const requestId = String(formData.get("request_id") ?? "");
  const providedPath = String(formData.get("storage_path") ?? "").trim();
  const file = formData.get("video");
  if (!requestId || (!providedPath && (!(file instanceof File) || file.size === 0))) {
    return { error: "Request and video file are required." };
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    redirect("/login");
  }

  const { data: requestDetails } = await supabase
    .from("requests")
    .select("doctor_name,created_by,company_id")
    .eq("id", requestId)
    .maybeSingle<{ doctor_name: string; created_by: string; company_id: string }>();

  let filePath = providedPath;
  if (!filePath) {
    if (!(file instanceof File)) {
      return { error: "Video file is missing." };
    }
    filePath = `${requestId}/${Date.now()}-${safeFileName(file.name)}`;
    const { error: uploadError } = await supabase.storage
      .from("videos")
      .upload(filePath, Buffer.from(await file.arrayBuffer()), {
        contentType: file.type || "video/mp4",
        upsert: true,
      });

    if (uploadError) {
      console.error(uploadError.message);
      return { error: uploadError.message };
    }
  }

  const { error: upsertError } = await supabase.from("videos").upsert(
    {
      request_id: requestId,
      storage_path: filePath,
      uploaded_by: user.id,
    },
    { onConflict: "request_id" },
  );

  if (upsertError) {
    console.error(upsertError.message);
    return { error: upsertError.message };
  }

  const { error: requestError } = await supabase
    .from("requests")
    .update({ status: "video_delivered" })
    .eq("id", requestId);

  if (requestError) {
    console.error(requestError.message);
    return { error: requestError.message };
  }

  revalidatePath(`/admin/requests/${requestId}`);
  revalidatePath(`/requests/${requestId}`);
  revalidatePath(`/supervisor/requests/${requestId}`);
  revalidatePath("/admin/dashboard");
  revalidatePath("/supervisor/dashboard");

  await trackStaffEvent(
    "video_uploaded",
    { request_id: requestId, company_id: requestDetails?.company_id },
    user.id,
  );

  if (requestDetails) {
    await sendPushNotifications(
      {
        userIds: [requestDetails.created_by],
        companyId: requestDetails.company_id,
        roles: ["supervisor"],
      },
      {
        title: "Final Video Delivered",
        body: `The final landscape video for ${requestDetails.doctor_name} is ready to review and download.`,
        urlsByRole: {
          ops: `/requests/${requestId}`,
          supervisor: `/supervisor/requests/${requestId}`,
        },
        tag: `video-delivered-${requestId}`,
      },
    );
  }

  return { success: true };
}

export async function createCompanyWithOpsAction(formData: FormData) {
  const companyName = String(formData.get("company_name") ?? "").trim();
  const fullName = String(formData.get("full_name") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const password = String(formData.get("password") ?? "");
  const role = String(formData.get("role") ?? "ops").trim();

  if (!companyName || !fullName || !email || password.length < 8) {
    return;
  }

  if (role !== "ops" && role !== "supervisor") {
    return;
  }

  const adminClient = createAdminClient();

  const { data: company, error: companyError } = await adminClient
    .from("companies")
    .insert({ name: companyName })
    .select("id")
    .single<{ id: string }>();

  if (companyError || !company) {
    console.error(companyError?.message ?? "Could not create company.");
    return;
  }

  const { data: createdUser, error: userError } =
    await adminClient.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });

  if (userError || !createdUser.user) {
    console.error(userError?.message ?? "Could not create auth user.");
    return;
  }

  const { error: profileError } = await adminClient.from("profiles").insert({
    id: createdUser.user.id,
    email,
    full_name: fullName,
    role,
    company_id: company.id,
  });

  if (profileError) {
    console.error(profileError.message);
    return;
  }

  await trackStaffEvent("company_created", { company_id: company.id, first_user_role: role });

  revalidatePath("/admin/companies");
}

export async function addUserToCompanyAction(formData: FormData) {
  const companyId = String(formData.get("company_id") ?? "").trim();
  const fullName = String(formData.get("full_name") ?? "").trim();
  const email = String(formData.get("email") ?? "").trim().toLowerCase();
  const password = String(formData.get("password") ?? "");
  const role = String(formData.get("role") ?? "ops").trim();

  if (!companyId || !fullName || !email || password.length < 8) {
    return;
  }

  if (role !== "ops" && role !== "supervisor") {
    return;
  }

  const adminClient = createAdminClient();

  const { data: createdUser, error: userError } =
    await adminClient.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    });

  if (userError || !createdUser.user) {
    console.error(userError?.message ?? "Could not create auth user.");
    return;
  }

  const { error: profileError } = await adminClient.from("profiles").insert({
    id: createdUser.user.id,
    email,
    full_name: fullName,
    role,
    company_id: companyId,
  });

  if (profileError) {
    console.error(profileError.message);
    return;
  }

  await trackStaffEvent("user_added_to_company", { company_id: companyId, new_user_role: role });

  revalidatePath("/admin/companies");
}

"use server";

import {
  areAttachmentPathsAllowed,
  collectFeedbackAttachments,
  FeedbackAttachment,
  parseOverallAttachmentsJson,
} from "@/lib/storyboard";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { sendStoryboardApproval, sendStoryboardRevision } from "@/lib/actions";
import {
  buildDoctorReviewLink,
  DOCTOR_REVIEW_LINK_TTL_HOURS,
  generateDoctorReviewToken,
  getRequestBaseUrl,
  hashDoctorReviewToken,
  isDoctorReviewExpired,
  parseStoryboardReviewSelections,
  validateStoryboardSelectionsAgainstStoryboard,
} from "@/lib/doctor-storyboard-review";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { trackDoctorEvent, trackStaffEvent } from "@/lib/analytics";
import {
  DoctorStoryboardReviewSessionRow,
  RequestRow,
  StoryboardRow,
} from "@/lib/types";
import { sendPushNotifications } from "@/lib/push-notifications";

export interface DoctorStoryboardReviewLinkActionState {
  error: string;
  reviewUrl: string;
  expiresAt: string;
}

async function getOwnedStoryboardReviewRequest(requestId: string) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    redirect("/login");
  }

  const { data: request } = await supabase
    .from("requests")
    .select("id,created_by,status,company_id")
    .eq("id", requestId)
    .maybeSingle<Pick<RequestRow, "id" | "created_by" | "status" | "company_id">>();

  if (!request || request.created_by !== user.id || request.status !== "storyboard_review") {
    return null;
  }

  return { userId: user.id, request };
}

export async function generateDoctorStoryboardReviewLinkAction(
  _previousState: DoctorStoryboardReviewLinkActionState,
  formData: FormData,
): Promise<DoctorStoryboardReviewLinkActionState> {
  const requestId = String(formData.get("request_id") ?? "").trim();
  if (!requestId) {
    return { error: "Request is required.", reviewUrl: "", expiresAt: "" };
  }

  const owned = await getOwnedStoryboardReviewRequest(requestId);
  if (!owned) {
    return {
      error: "Only your own storyboard reviews can be shared.",
      reviewUrl: "",
      expiresAt: "",
    };
  }

  const adminClient = createAdminClient();
  const { data: storyboard } = await adminClient
    .from("storyboards")
    .select("*")
    .eq("request_id", requestId)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle<StoryboardRow>();

  if (!storyboard) {
    return {
      error: "No storyboard is available to share yet.",
      reviewUrl: "",
      expiresAt: "",
    };
  }

  await adminClient
    .from("doctor_storyboard_review_sessions")
    .update({ status: "revoked" })
    .eq("request_id", requestId)
    .eq("status", "active");

  const token = generateDoctorReviewToken();
  const expiresAt = new Date(
    Date.now() + DOCTOR_REVIEW_LINK_TTL_HOURS * 60 * 60 * 1000,
  ).toISOString();

  const { error } = await adminClient.from("doctor_storyboard_review_sessions").insert({
    request_id: requestId,
    storyboard_id: storyboard.id,
    storyboard_version: storyboard.version,
    created_by: owned.userId,
    token_hash: hashDoctorReviewToken(token),
    expires_at: expiresAt,
    storyboard_storage_path: storyboard.storage_path,
    storyboard_slides: storyboard.slides,
  });

  if (error) {
    return { error: error.message, reviewUrl: "", expiresAt: "" };
  }

  await trackStaffEvent(
    "doctor_storyboard_review_link_generated",
    {
      request_id: requestId,
      company_id: owned.request.company_id,
      storyboard_version: storyboard.version,
    },
    owned.userId,
  );

  revalidatePath(`/requests/${requestId}`);

  return {
    error: "",
    reviewUrl: buildDoctorReviewLink(await getRequestBaseUrl(), token).replace(
      "/doctor-review/",
      "/doctor-storyboard-review/",
    ),
    expiresAt,
  };
}

export async function revokeDoctorStoryboardReviewLinkAction(formData: FormData) {
  const requestId = String(formData.get("request_id") ?? "").trim();
  if (!requestId) {
    return;
  }

  const owned = await getOwnedStoryboardReviewRequest(requestId);
  if (!owned) {
    return;
  }

  const adminClient = createAdminClient();
  await adminClient
    .from("doctor_storyboard_review_sessions")
    .update({ status: "revoked" })
    .eq("request_id", requestId)
    .eq("status", "active");

  await trackStaffEvent(
    "doctor_storyboard_review_link_revoked",
    { request_id: requestId, company_id: owned.request.company_id },
    owned.userId,
  );

  revalidatePath(`/requests/${requestId}`);
}

export type ApplyDoctorReviewState = { error: string };

/**
 * Applies a doctor's submitted review (approve or request a revision).
 * The review is only marked "applied" when that worked; otherwise ops sees why, and the
 * doctor's feedback stays available.
 */
export async function applyDoctorStoryboardReviewAction(
  _previousState: ApplyDoctorReviewState,
  formData: FormData,
): Promise<ApplyDoctorReviewState> {
  const requestId = String(formData.get("request_id") ?? "").trim();
  const sessionId = String(formData.get("session_id") ?? "").trim();

  if (!requestId || !sessionId) {
    return { error: "Missing review details. Refresh the page and try again." };
  }

  const owned = await getOwnedStoryboardReviewRequest(requestId);
  if (!owned) {
    return { error: "This request can't be updated right now. Refresh the page and try again." };
  }

  const adminClient = createAdminClient();
  const { data: session } = await adminClient
    .from("doctor_storyboard_review_sessions")
    .select("*")
    .eq("id", sessionId)
    .eq("request_id", requestId)
    .maybeSingle<DoctorStoryboardReviewSessionRow>();

  if (!session || session.status !== "submitted" || !session.submitted_decision) {
    return { error: "This doctor review was already applied or is no longer available." };
  }

  let result: Awaited<ReturnType<typeof sendStoryboardRevision>>;
  if (session.submitted_decision === "approve") {
    const actionFormData = new FormData();
    actionFormData.set("request_id", requestId);
    actionFormData.set("feedback_source", "doctor");
    result = await sendStoryboardApproval(actionFormData);
  } else {
    // One revision comment carries everything the doctor sent (comments, overall note, photos),
    // so it can be downloaded as its own revision pack.
    const actionFormData = new FormData();
    actionFormData.set("request_id", requestId);
    actionFormData.set("feedback_source", "doctor");
    if ((session.submitted_selections?.length ?? 0) > 0) {
      actionFormData.set(
        "selections_json",
        JSON.stringify(session.submitted_selections ?? []),
      );
    }
    if (session.submitted_comment?.trim()) {
      actionFormData.set("overall_comment", session.submitted_comment.trim());
    }
    if ((session.submitted_attachments?.length ?? 0) > 0) {
      actionFormData.set(
        "overall_attachments_json",
        JSON.stringify(session.submitted_attachments ?? []),
      );
    }

    result = await sendStoryboardRevision(actionFormData);
  }

  if (!result.ok) {
    return { error: `The doctor's review wasn't applied: ${result.error}` };
  }

  await adminClient
    .from("doctor_storyboard_review_sessions")
    .update({ status: "applied" })
    .eq("id", session.id)
    .eq("status", "submitted");

  await trackStaffEvent(
    "doctor_storyboard_review_applied",
    {
      request_id: requestId,
      company_id: owned.request.company_id,
      decision: session.submitted_decision,
    },
    owned.userId,
  );

  revalidatePath(`/requests/${requestId}`);
  return { error: "" };
}

export async function submitDoctorStoryboardReviewAction(formData: FormData) {
  const token = String(formData.get("token") ?? "").trim();
  const decision = String(formData.get("decision") ?? "").trim();
  const overallComment = String(formData.get("overall_comment") ?? "").trim();

  if (!token || (decision !== "approve" && decision !== "changes_requested")) {
    redirect(`/doctor-storyboard-review/${token}?error=Please choose a review decision.`);
  }

  const tokenHash = hashDoctorReviewToken(token);
  const adminClient = createAdminClient();
  const { data: session } = await adminClient
    .from("doctor_storyboard_review_sessions")
    .select("*")
    .eq("token_hash", tokenHash)
    .maybeSingle<DoctorStoryboardReviewSessionRow>();

  if (!session) {
    redirect(`/doctor-storyboard-review/${token}?error=This review link is invalid.`);
  }

  if (session.status !== "active") {
    redirect(`/doctor-storyboard-review/${token}?error=This review link is no longer editable.`);
  }

  if (isDoctorReviewExpired(session)) {
    await adminClient
      .from("doctor_storyboard_review_sessions")
      .update({ status: "revoked" })
      .eq("id", session.id)
      .eq("status", "active");

    redirect(`/doctor-storyboard-review/${token}?error=This review link has expired.`);
  }

  let selections = [];
  let overallAttachments: FeedbackAttachment[] = [];
  try {
    selections = parseStoryboardReviewSelections(
      String(formData.get("selections_json") ?? "[]"),
    );
    overallAttachments = parseOverallAttachmentsJson(
      String(formData.get("overall_attachments_json") ?? ""),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid storyboard feedback.";
    redirect(`/doctor-storyboard-review/${token}?error=${encodeURIComponent(message)}`);
  }

  if (
    selections.length > 0 &&
    !validateStoryboardSelectionsAgainstStoryboard(selections, {
      slides: session.storyboard_slides,
      storage_path: session.storyboard_storage_path,
    })
  ) {
    redirect(`/doctor-storyboard-review/${token}?error=Invalid storyboard feedback was submitted.`);
  }

  const attachments = collectFeedbackAttachments(selections, overallAttachments);
  if (attachments.length > 0) {
    const { data: reviewedRequest } = await adminClient
      .from("requests")
      .select("company_id")
      .eq("id", session.request_id)
      .maybeSingle<{ company_id: string }>();
    if (!reviewedRequest || !areAttachmentPathsAllowed(attachments, reviewedRequest.company_id)) {
      redirect(`/doctor-storyboard-review/${token}?error=Invalid images were submitted.`);
    }
  }

  if (
    decision === "changes_requested" &&
    !overallComment &&
    selections.length === 0 &&
    overallAttachments.length === 0
  ) {
    redirect(
      `/doctor-storyboard-review/${token}?error=Please add change details before submitting.`,
    );
  }

  const { error } = await adminClient
    .from("doctor_storyboard_review_sessions")
    .update({
      status: "submitted",
      submitted_decision: decision,
      submitted_comment: overallComment || null,
      submitted_selections: selections,
      // Only sent when there are images, so links keep working before the column exists.
      ...(overallAttachments.length > 0 ? { submitted_attachments: overallAttachments } : {}),
      submitted_at: new Date().toISOString(),
    })
    .eq("id", session.id)
    .eq("status", "active");

  if (error) {
    redirect(`/doctor-storyboard-review/${token}?error=${encodeURIComponent(error.message)}`);
  }

  const { data: request } = await adminClient
    .from("requests")
    .select("doctor_name,created_by,company_id")
    .eq("id", session.request_id)
    .maybeSingle<{ doctor_name: string; created_by: string; company_id: string }>();

  if (request) {
    await sendPushNotifications(
      { userIds: [request.created_by] },
      {
        title: "Doctor Reviewed The Storyboard",
        body: `${request.doctor_name} responded to storyboard v${session.storyboard_version}. Review the feedback and confirm the next step.`,
        urlsByRole: {
          ops: `/requests/${session.request_id}`,
        },
        tag: `doctor-storyboard-review-${session.request_id}`,
      },
    );
  }

  trackDoctorEvent("doctor_storyboard_review_submitted", session.request_id, {
    company_id: request?.company_id,
    decision,
    storyboard_version: session.storyboard_version,
    slide_comment_count: selections.length,
    photo_count: attachments.length,
  });

  revalidatePath(`/requests/${session.request_id}`);
  redirect(`/doctor-storyboard-review/${token}?submitted=1`);
}

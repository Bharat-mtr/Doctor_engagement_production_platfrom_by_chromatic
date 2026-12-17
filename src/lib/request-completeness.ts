import { REQUEST_FORM_FIELDS } from "@/config/request-form";
import { SUPPORTING_PHOTO_FIELD_CONFIGS } from "@/lib/supporting-photos";

/**
 * One place that decides what a request still needs before it can be submitted.
 * The request form, the server's submit check and the draft page all use it, so they
 * always agree on what is missing.
 */

export type MissingItem = {
  /** Stable key, e.g. "city" or "young_photo". */
  key: string;
  /** What the MR sees, e.g. "City". */
  label: string;
  /** The id of the form element to scroll to and focus. */
  target: string;
};

export type RecommendedPhotoGap = {
  fieldKey: string;
  label: string;
  /** The id of the photo box in the form. */
  target: string;
};

export type CompletenessInput = {
  doctorName: string;
  /** Saved form values: doctor_type, video_duration, question keys, photo ages. */
  values: Record<string, unknown>;
  hasYoungPhoto: boolean;
  hasCurrentPhoto: boolean;
  /** Question keys that have at least one supporting photo attached (or uploading). */
  supportingPhotoFieldKeys: Iterable<string>;
};

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

export function supportingPhotoTargetId(fieldKey: string) {
  return `supporting_photos_${fieldKey}`;
}

/** Required questions, in the order they appear in the form. */
const REQUIRED_QUESTION_FIELDS = REQUEST_FORM_FIELDS.filter(
  (field) => field.active !== false && field.required && field.key !== "personal_journey",
);

export function findMissingRequiredItems(input: CompletenessInput): MissingItem[] {
  const missing: MissingItem[] = [];
  const { values } = input;

  if (!input.doctorName.trim()) {
    missing.push({ key: "doctor_name", label: "Doctor's full name", target: "doctor_name" });
  }
  if (!text(values.doctor_type)) {
    missing.push({ key: "doctor_type", label: "Doctor type", target: "field_doctor_type" });
  }
  if (!text(values.video_duration)) {
    missing.push({ key: "video_duration", label: "Video duration", target: "field_video_duration" });
  }
  for (const field of REQUIRED_QUESTION_FIELDS) {
    if (!text(values[field.key])) {
      missing.push({ key: field.key, label: field.label, target: `field_${field.key}` });
    }
  }
  if (!text(values.young_photo_age)) {
    missing.push({
      key: "young_photo_age",
      label: "Age in younger photo",
      target: "field_young_photo_age",
    });
  }
  if (!input.hasYoungPhoto) {
    missing.push({ key: "young_photo", label: "Younger photo", target: "young_photo" });
  }
  if (!text(values.current_photo_age)) {
    missing.push({
      key: "current_photo_age",
      label: "Age in current photo",
      target: "field_current_photo_age",
    });
  }
  if (!input.hasCurrentPhoto) {
    missing.push({ key: "current_photo", label: "Current / recent photo", target: "current_photo" });
  }

  return missing;
}

/**
 * Photos marked "Recommended" in the form. They are optional, but without them the final
 * video uses AI-generated visuals for that part, so the MR gets a soft warning.
 * A question's photo only counts when that question applies: the clinic/programme photo is
 * only expected if the MR answered the clinic/programme question.
 */
const RECOMMENDED_PHOTO_LABELS: Record<string, string> = {
  primary_hospital_institution: "Hospital / clinic photo",
  colleges_universities_attended: "College / university photo",
  clinics_programmes_foundations: "Clinic / programme photo",
};

const RECOMMENDED_PHOTO_FIELD_KEYS = SUPPORTING_PHOTO_FIELD_CONFIGS.filter(
  (config) => config.highlight,
).map((config) => config.fieldKey);

export function findMissingRecommendedPhotos(input: CompletenessInput): RecommendedPhotoGap[] {
  const withPhotos = new Set(input.supportingPhotoFieldKeys);
  const requiredKeys = new Set(REQUIRED_QUESTION_FIELDS.map((field) => field.key));

  return RECOMMENDED_PHOTO_FIELD_KEYS.filter((fieldKey) => {
    if (withPhotos.has(fieldKey)) {
      return false;
    }
    // Optional questions only expect a photo once they have an answer.
    return requiredKeys.has(fieldKey) || Boolean(text(input.values[fieldKey]));
  }).map((fieldKey) => ({
    fieldKey,
    label: RECOMMENDED_PHOTO_LABELS[fieldKey] ?? "Photo",
    target: supportingPhotoTargetId(fieldKey),
  }));
}

/** Builds the check input from a request's saved form_data (drafts on the server). */
export function completenessInputFromSavedRequest(
  doctorName: string,
  formData: Record<string, unknown>,
  supportingPhotos: { fieldKey: string }[],
): CompletenessInput {
  return {
    doctorName,
    values: formData,
    hasYoungPhoto: Boolean(text(formData.young_photo_path)),
    hasCurrentPhoto: Boolean(text(formData.current_photo_path)),
    supportingPhotoFieldKeys: supportingPhotos.map((photo) => photo.fieldKey),
  };
}

export function describeMissingItems(items: MissingItem[]) {
  return `Please complete: ${items.map((item) => item.label).join(", ")}.`;
}

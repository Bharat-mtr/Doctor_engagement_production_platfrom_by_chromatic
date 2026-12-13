import { parseAdditionalReferencePhotos, parseAssetPathStrings } from "@/lib/additional-reference-photos";
import {
  getSupportingPhotoConfig,
  groupSupportingPhotosByField,
  parseSupportingPhotos,
} from "@/lib/supporting-photos";
import type { JsonRecord } from "@/lib/types";

export type RequestImageAsset = {
  path: string;
  label: string;
  /** Path inside the download ZIP, e.g. `reference/01-age-25-younger-photo.jpg`. */
  fileName: string;
  group: "reference" | "supporting";
};

type ReferenceCandidate = {
  path: string;
  kind: "younger" | "current" | "reference";
  age: string | null;
  sourceIndex: number;
};

const REFERENCE_KIND_LABEL: Record<ReferenceCandidate["kind"], string> = {
  younger: "Younger Photo",
  current: "Current Photo",
  reference: "Reference Photo",
};

function getFallbackFieldLabel(key: string) {
  return key.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function getExtension(path: string) {
  const cleanPath = path.split("?")[0] ?? path;
  const fileName = cleanPath.split("/").pop() ?? "";
  const extension = fileName.match(/\.[a-z0-9]+$/i)?.[0];
  return extension?.toLowerCase() ?? ".jpg";
}

export function safeFileSegment(value: string) {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

/** Pulls the number out of free-text ages like "around 25 yrs" → "25". */
export function normalizePhotoAge(raw: unknown): string | null {
  if (typeof raw !== "string" && typeof raw !== "number") {
    return null;
  }
  const match = String(raw).match(/\d+/);
  return match ? String(Number(match[0])) : null;
}

function singular(label: string) {
  return label.replace(/\bphotos\b/i, "photo");
}

export function getRequestImageAssets(formData: JsonRecord): RequestImageAsset[] {
  const assetPathSet = new Set(parseAssetPathStrings(formData.asset_paths));
  const seen = new Set<string>();
  const isUsable = (path: string) => Boolean(path) && assetPathSet.has(path) && !seen.has(path);

  const references: ReferenceCandidate[] = [];
  const addReference = (path: unknown, kind: ReferenceCandidate["kind"], age: unknown) => {
    if (typeof path !== "string" || !isUsable(path)) {
      return;
    }
    seen.add(path);
    references.push({ path, kind, age: normalizePhotoAge(age), sourceIndex: references.length });
  };

  addReference(formData.young_photo_path, "younger", formData.young_photo_age);
  addReference(formData.current_photo_path, "current", formData.current_photo_age);
  for (const photo of parseAdditionalReferencePhotos(formData.additional_reference_photos)) {
    addReference(photo.path, "reference", photo.age);
  }

  // Youngest → oldest so the folder reads chronologically; unknown ages go last.
  references.sort((a, b) => {
    const ageA = a.age === null ? Number.POSITIVE_INFINITY : Number(a.age);
    const ageB = b.age === null ? Number.POSITIVE_INFINITY : Number(b.age);
    return ageA - ageB || a.sourceIndex - b.sourceIndex;
  });

  const images: RequestImageAsset[] = references.map((ref, index) => {
    const kindLabel = REFERENCE_KIND_LABEL[ref.kind];
    const ageSegment = ref.age ? `age-${ref.age}` : "age-unknown";
    return {
      path: ref.path,
      group: "reference",
      label: ref.age ? `${kindLabel} – Age ${ref.age}` : `${kindLabel} – Age unknown`,
      fileName: `reference/${String(index + 1).padStart(2, "0")}-${ageSegment}-${safeFileSegment(kindLabel)}${getExtension(ref.path)}`,
    };
  });

  for (const [fieldKey, photos] of groupSupportingPhotosByField(
    parseSupportingPhotos(formData.supporting_photos),
  )) {
    const sectionLabel = getSupportingPhotoConfig(fieldKey)?.label ?? getFallbackFieldLabel(fieldKey);
    const baseName = safeFileSegment(singular(sectionLabel)) || "supporting-photo";
    let count = 0;
    for (const photo of photos) {
      if (!isUsable(photo.path)) {
        continue;
      }
      seen.add(photo.path);
      count += 1;
      images.push({
        path: photo.path,
        group: "supporting",
        label: `${sectionLabel} ${count}`,
        fileName: `supporting/${baseName}-${count}${getExtension(photo.path)}`,
      });
    }
  }

  return images;
}

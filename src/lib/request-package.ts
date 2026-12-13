import { parseAssetPathStrings } from "@/lib/additional-reference-photos";
import { getRequestImageAssets, safeFileSegment } from "@/lib/request-image-assets";
import type { JsonRecord } from "@/lib/types";

/** One uploaded file of a request, and where it goes in the downloaded package. */
export type RequestPackageFile = {
  /** Path in the `request-assets` bucket. */
  path: string;
  /** Path inside the package folder, e.g. `images/reference/01-age-35-younger-photo.jpg`. */
  file: string;
  label: string;
  kind: "image" | "audio" | "document";
};

function extensionOf(path: string) {
  return (path.split("?")[0].split("/").pop() ?? "").match(/\.[a-z0-9]+$/i)?.[0]?.toLowerCase() ?? "";
}

/** `company/1734012345-My Report.pdf` → `my-report.pdf` (drops the upload timestamp). */
function readableName(path: string) {
  const base = path.split("?")[0].split("/").pop() ?? "file";
  const extension = extensionOf(base);
  const stem = base.slice(0, base.length - extension.length).replace(/^\d{10,}-/, "");
  return `${safeFileSegment(stem) || "file"}${extension}`;
}

/**
 * Every file uploaded with a request: photos (named as in the images ZIP), the journey audio
 * and any documents, each with a readable path inside the package.
 */
export function getRequestPackageFiles(formData: JsonRecord): RequestPackageFile[] {
  const files: RequestPackageFile[] = getRequestImageAssets(formData).map((asset) => ({
    path: asset.path,
    file: `images/${asset.fileName}`,
    label: asset.label,
    kind: "image",
  }));
  const taken = new Set(files.map((entry) => entry.path));
  const usedNames = new Set(files.map((entry) => entry.file));

  const uniqueName = (name: string) => {
    if (!usedNames.has(name)) {
      usedNames.add(name);
      return name;
    }
    const extension = extensionOf(name);
    const stem = name.slice(0, name.length - extension.length);
    let count = 2;
    while (usedNames.has(`${stem}-${count}${extension}`)) {
      count += 1;
    }
    const next = `${stem}-${count}${extension}`;
    usedNames.add(next);
    return next;
  };

  const audioPath =
    typeof formData.journey_audio_path === "string" ? formData.journey_audio_path : "";

  for (const path of parseAssetPathStrings(formData.asset_paths)) {
    if (!path || taken.has(path)) {
      continue;
    }
    taken.add(path);
    if (path === audioPath) {
      files.push({
        path,
        file: uniqueName(`audio/personal-journey${extensionOf(path) || ".webm"}`),
        label: "Personal journey audio",
        kind: "audio",
      });
      continue;
    }
    files.push({
      path,
      file: uniqueName(`documents/${readableName(path)}`),
      label: readableName(path),
      kind: "document",
    });
  }

  return files;
}

function replacePaths(value: unknown, fileByPath: Map<string, string>): unknown {
  if (typeof value === "string") {
    return fileByPath.get(value) ?? value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => replacePaths(item, fileByPath));
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, replacePaths(item, fileByPath)]),
    );
  }
  return value;
}

/**
 * The request JSON (same as the admin "Request JSON" panel) with every storage path swapped
 * for the file's place in the package, plus a `files` list describing each file.
 */
export function buildRequestPackageJson(
  data: JsonRecord,
  files: RequestPackageFile[],
): Record<string, unknown> {
  const fileByPath = new Map(files.map((entry) => [entry.path, entry.file]));
  return {
    ...(replacePaths(data, fileByPath) as Record<string, unknown>),
    files: files.map((entry) => ({ file: entry.file, label: entry.label, type: entry.kind })),
  };
}

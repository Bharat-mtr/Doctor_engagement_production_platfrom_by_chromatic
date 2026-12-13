/**
 * Which files count as photos for feedback uploads.
 * Every normal photo format is allowed (phones, cameras, screenshots, scans); only files that
 * aren't photos, or SVG drawings (which can carry code), are refused.
 */

const PHOTO_EXTENSIONS = [
  "jpg",
  "jpeg",
  "jfif",
  "pjpeg",
  "png",
  "webp",
  "heic",
  "heif",
  "avif",
  "gif",
  "bmp",
  "tif",
  "tiff",
  "dng",
] as const;

const CONTENT_TYPE_BY_EXTENSION: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  jfif: "image/jpeg",
  pjpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  heic: "image/heic",
  heif: "image/heif",
  avif: "image/avif",
  gif: "image/gif",
  bmp: "image/bmp",
  tif: "image/tiff",
  tiff: "image/tiff",
  dng: "image/x-adobe-dng",
};

/** For `<input type="file" accept=…>`: some systems hide HEIC/HEIF under "image/*" alone. */
export const PHOTO_ACCEPT = `image/*,${PHOTO_EXTENSIONS.map((extension) => `.${extension}`).join(",")}`;

export const PHOTO_FORMATS_LABEL = "JPG, PNG, HEIC, WebP, or another photo format";

function extensionOf(name: string) {
  const match = name.toLowerCase().match(/\.([a-z0-9]+)$/);
  return match ? match[1] : "";
}

function isSvg(type: string, extension: string) {
  return type.toLowerCase().includes("svg") || extension === "svg" || extension === "svgz";
}

/** True for any photo. Some browsers send no type for HEIC, so the file name is checked too. */
export function isAllowedPhoto(file: { type: string; name: string }) {
  const type = (file.type || "").toLowerCase();
  const extension = extensionOf(file.name || "");
  if (isSvg(type, extension)) {
    return false;
  }
  if (type.startsWith("image/")) {
    return true;
  }
  return (PHOTO_EXTENSIONS as readonly string[]).includes(extension);
}

/** The extension and content type to store a photo with (keeps the real format, e.g. HEIC). */
export function photoStorageFormat(file: { type: string; name: string }) {
  const type = (file.type || "").toLowerCase();
  const fromName = extensionOf(file.name || "");
  if ((PHOTO_EXTENSIONS as readonly string[]).includes(fromName)) {
    return {
      extension: fromName === "jpeg" ? "jpg" : fromName,
      contentType: type.startsWith("image/") ? type : CONTENT_TYPE_BY_EXTENSION[fromName],
    };
  }
  const fromType = Object.entries(CONTENT_TYPE_BY_EXTENSION).find(([, value]) => value === type);
  return {
    extension: fromType ? (fromType[0] === "jpeg" ? "jpg" : fromType[0]) : "jpg",
    contentType: type.startsWith("image/") ? type : "image/jpeg",
  };
}

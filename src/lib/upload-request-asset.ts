import * as tus from "tus-js-client";

import { createClient } from "@/lib/supabase/client";

const SERVER_UPLOAD_LIMIT = 3_500_000;
const RESUMABLE_CHUNK_SIZE = 6 * 1024 * 1024;
const RETRY_DELAYS_MS = [0, 1500, 4000, 8000];
const OFFLINE_WAIT_MS = 30_000;

class UploadError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

type ResumableSession = { path: string; upload: tus.Upload };

const resumableSessions = new WeakMap<File, ResumableSession>();

function safeFileName(fileName: string) {
  return fileName.toLowerCase().replace(/[^a-z0-9.\-_]/g, "-");
}

function displayName(file: File) {
  return file.name.trim() || "photo";
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitUntilOnline() {
  if (typeof navigator === "undefined" || navigator.onLine) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const done = () => {
      window.removeEventListener("online", done);
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(done, OFFLINE_WAIT_MS);
    window.addEventListener("online", done);
  });
}

function resumableEndpoint() {
  const base = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/$/, "");
  const match = base.match(/^https:\/\/([a-z0-9]+)\.supabase\.co$/i);
  const storageBase = match ? `https://${match[1]}.storage.supabase.co` : base;
  return `${storageBase}/storage/v1/upload/resumable/sign`;
}

export async function readRequestFile(file: File, label: string) {
  if (file.size <= 0) {
    throw new UploadError(`The ${label} is empty. Choose that photo again.`, false);
  }

  let bytes: ArrayBuffer;
  try {
    bytes = await file.arrayBuffer();
  } catch {
    throw new UploadError(
      `Couldn't open the ${label} (${displayName(file)}). Choose that photo again from your gallery.`,
      false,
    );
  }

  if (bytes.byteLength <= 0) {
    throw new UploadError(
      `Couldn't open the ${label} (${displayName(file)}). Choose that photo again from your gallery.`,
      false,
    );
  }

  return new File([bytes], displayName(file), {
    type: file.type || "application/octet-stream",
  });
}

async function readJson<T>(response: Response) {
  try {
    return (await response.json()) as T;
  } catch {
    return {} as T;
  }
}

function errorForStatus(status: number, fallback: string) {
  if (status === 401) {
    return new UploadError("Your session expired. Log in again, then choose the photo again.", false);
  }
  if (status === 403 || status === 400 || status === 413 || status === 415) {
    return new UploadError(fallback, false);
  }
  return new UploadError(fallback, true);
}

async function requestSignedUpload(file: File, prefix: string) {
  let response: Response;
  try {
    response = await fetch("/api/uploads/signed-url", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        bucket: "request-assets",
        filename: `${prefix}-${safeFileName(file.name)}`,
      }),
    });
  } catch {
    throw new UploadError("Network error", true);
  }

  const payload = await readJson<{ path?: string; token?: string; error?: string }>(response);
  if (!response.ok || !payload.path || !payload.token) {
    throw errorForStatus(response.status, payload.error ?? "Failed to prepare asset upload.");
  }

  return { path: payload.path, token: payload.token };
}

async function uploadDirect(file: File, prefix: string) {
  const { path, token } = await requestSignedUpload(file, prefix);
  const supabase = createClient();
  const { error } = await supabase.storage
    .from("request-assets")
    .uploadToSignedUrl(path, token, file, { upsert: true });

  if (error) {
    const status = "status" in error && typeof error.status === "number" ? error.status : 0;
    throw status ? errorForStatus(status, error.message) : new UploadError(error.message, true);
  }

  return path;
}

async function uploadViaServer(file: File, prefix: string) {
  const body = new FormData();
  body.set("file", file);
  body.set("prefix", prefix);

  let response: Response;
  try {
    response = await fetch("/api/uploads/request-asset", { method: "POST", body });
  } catch {
    throw new UploadError("Network error", true);
  }

  const payload = await readJson<{ path?: string; error?: string }>(response);
  if (!response.ok || !payload.path) {
    throw errorForStatus(response.status, payload.error ?? "Upload failed.");
  }

  return payload.path;
}

async function uploadResumable(file: File, prefix: string) {
  let session = resumableSessions.get(file);
  if (!session) {
    const { path, token } = await requestSignedUpload(file, prefix);
    const upload = new tus.Upload(file, {
      endpoint: resumableEndpoint(),
      retryDelays: [0, 1000, 3000, 5000, 10000],
      headers: {
        "x-signature": token,
        apikey: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "",
        "x-upsert": "true",
      },
      uploadDataDuringCreation: true,
      storeFingerprintForResuming: false,
      metadata: {
        bucketName: "request-assets",
        objectName: path,
        contentType: file.type || "application/octet-stream",
        cacheControl: "3600",
      },
      chunkSize: RESUMABLE_CHUNK_SIZE,
    });
    session = { path, upload };
    resumableSessions.set(file, session);
  }

  const { path, upload } = session;
  try {
    await new Promise<void>((resolve, reject) => {
      upload.options.onSuccess = () => resolve();
      upload.options.onError = (error) => reject(error);
      upload.start();
    });
  } catch (error) {
    const status =
      error instanceof tus.DetailedError ? (error.originalResponse?.getStatus() ?? 0) : 0;
    if (status >= 400 && status < 500) {
      resumableSessions.delete(file);
    }
    if (status === 401 || status === 413 || status === 415) {
      throw errorForStatus(status, error instanceof Error ? error.message : "Upload failed.");
    }
    throw new UploadError(error instanceof Error ? error.message : "Upload failed.", true);
  }

  resumableSessions.delete(file);
  return path;
}

async function attemptUpload(file: File, prefix: string) {
  if (file.size > SERVER_UPLOAD_LIMIT) {
    return uploadResumable(file, prefix);
  }

  try {
    return await uploadDirect(file, prefix);
  } catch (directError) {
    if (directError instanceof UploadError && !directError.retryable) {
      throw directError;
    }
    return uploadViaServer(file, prefix);
  }
}

export async function uploadRequestAsset(file: File, prefix: string, label: string) {
  let lastError: unknown = null;

  for (const delay of RETRY_DELAYS_MS) {
    if (delay) {
      await sleep(delay);
    }
    await waitUntilOnline();

    try {
      return await attemptUpload(file, prefix);
    } catch (uploadError) {
      lastError = uploadError;
      if (uploadError instanceof UploadError && !uploadError.retryable) {
        throw new UploadError(`Couldn't upload the ${label}: ${uploadError.message}`, false);
      }
    }
  }

  console.error("Request asset upload failed after retries", lastError);
  throw new UploadError(
    `Couldn't upload the ${label} (${displayName(file)}). Check the connection — it will keep trying, and again when you save.`,
    true,
  );
}

export function isRetryableUploadError(error: unknown) {
  return !(error instanceof UploadError) || error.retryable;
}

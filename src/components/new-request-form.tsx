"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { REQUEST_FORM_FIELDS } from "@/config/request-form";
import { resolveRequestFieldCopy } from "@/config/request-form-doctor-type-copy";
import {
  DEFAULT_VIDEO_DURATION,
  isVideoDuration,
  VIDEO_DURATION_FIELD,
  VIDEO_DURATION_OPTIONS,
} from "@/config/video-duration";
import { PHOTO_ACCEPT } from "@/lib/photo-formats";
import { saveRequestDraftAction, submitRequestAction } from "@/lib/actions";
import {
  MAX_ADDITIONAL_REFERENCE_PHOTOS,
  MAX_REFERENCE_PHOTOS_TOTAL,
} from "@/lib/additional-reference-photos";
import {
  getSupportingPhotoConfig,
  MAX_SUPPORTING_PHOTOS_PER_FIELD,
  SUPPORTING_PHOTO_FIELD_CONFIGS,
} from "@/lib/supporting-photos";
import {
  findMissingRecommendedPhotos,
  findMissingRequiredItems,
  supportingPhotoTargetId,
  type CompletenessInput,
  type MissingItem,
  type RecommendedPhotoGap,
} from "@/lib/request-completeness";
import { capture } from "@/lib/track-client";
import { createClient } from "@/lib/supabase/client";
import { MissingItemsDialog, RecommendedPhotosDialog } from "@/components/submit-check-dialogs";
import {
  isRetryableUploadError,
  readRequestFile,
  uploadRequestAsset,
} from "@/lib/upload-request-asset";
import type { AdditionalReferencePhoto, SupportingPhoto } from "@/lib/types";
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
import { Textarea } from "@/components/ui/textarea";
import { AlertCircleIcon, CameraIcon, CheckCircle2Icon, PlusIcon, Trash2Icon } from "lucide-react";

const selectClassName =
  "h-11 w-full rounded-sm border border-input bg-background px-3.5 text-sm outline-none transition-[border-color,box-shadow] focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 aria-invalid:border-destructive aria-invalid:ring-destructive/20";

const DOCTOR_TYPE_OPTIONS = [
  { value: "KOL", label: "KOL" },
  { value: "KBL", label: "KBL" },
  { value: "General", label: "General" },
] as const;

/** Button that opens a file picker allowing several images at once. */
function MultiImagePickerButton({
  label,
  disabled,
  variant = "outline",
  className,
  onFiles,
}: {
  label: string;
  disabled?: boolean;
  variant?: "outline" | "ghost";
  className?: string;
  onFiles: (files: File[]) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  return (
    <>
      <input
        ref={inputRef}
        type="file"
        accept={PHOTO_ACCEPT}
        multiple
        hidden
        onChange={(event) => {
          const files = Array.from(event.target.files ?? []).filter((file) => file.size > 0);
          event.target.value = "";
          if (files.length > 0) {
            onFiles(files);
          }
        }}
      />
      <Button
        type="button"
        variant={variant}
        size="sm"
        className={className}
        disabled={disabled}
        onClick={() => inputRef.current?.click()}
      >
        <PlusIcon className="size-3.5" />
        {label}
      </Button>
    </>
  );
}

function buildInitialFormValues(
  initialDoctorName?: string,
  initialFormData?: Record<string, string>,
) {
  const initialValues: Record<string, string> = {
    doctor_name: initialDoctorName ?? "",
    doctor_type: initialFormData?.doctor_type ?? "",
    video_duration: isVideoDuration(initialFormData?.video_duration)
      ? initialFormData.video_duration
      : DEFAULT_VIDEO_DURATION,
  };

  for (const field of REQUEST_FORM_FIELDS) {
    initialValues[field.key] = initialFormData?.[field.key] ?? "";
  }

  return initialValues;
}

/** Scrolls a field or photo box into the middle of the screen and focuses it. */
function goToTarget(target: string) {
  const element = document.getElementById(target);
  if (!element) {
    return;
  }
  element.scrollIntoView({ behavior: "smooth", block: "center" });
  if (
    element instanceof HTMLInputElement ||
    element instanceof HTMLSelectElement ||
    element instanceof HTMLTextAreaElement
  ) {
    element.focus({ preventScroll: true });
  }
}

const SAVE_RETRY_DELAYS_MS = [0, 1500, 4000];
const SNAPSHOT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

function isConnectionError(error: unknown) {
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /failed to fetch|load failed|network|unexpected response was received/i.test(message);
}

type FormSnapshot = {
  savedAt: number;
  clientRequestId: string;
  formValues: Record<string, string>;
  journeyInputMode: "text" | "audio";
  youngPhotoPath: string;
  currentPhotoPath: string;
  journeyAudioPath: string;
  additionalReferencePhotos: AdditionalReferencePhoto[];
  supportingPhotos: SupportingPhoto[];
};

function readFormSnapshot(key: string): FormSnapshot | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) {
      return null;
    }
    const snapshot = JSON.parse(raw) as FormSnapshot;
    if (!snapshot?.savedAt || Date.now() - snapshot.savedAt > SNAPSHOT_MAX_AGE_MS) {
      window.localStorage.removeItem(key);
      return null;
    }
    return snapshot;
  } catch {
    return null;
  }
}

function writeFormSnapshot(key: string, snapshot: FormSnapshot) {
  try {
    window.localStorage.setItem(key, JSON.stringify(snapshot));
  } catch {
    // Storage full or blocked; the form still works without the backup copy.
  }
}

function clearFormSnapshot(key: string) {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Storage blocked.
  }
}

type ExtraReferenceSlot = {
  id: string;
  age: string;
  path: string;
  previewUrl: string;
  uploading: boolean;
  uploadError: string;
};

type SupportingPhotoSlot = {
  id: string;
  fieldKey: string;
  path: string;
  previewUrl: string;
  uploading: boolean;
  uploadError: string;
};

function createExtraReferenceSlots(
  initial: AdditionalReferencePhoto[] | undefined,
): ExtraReferenceSlot[] {
  if (!initial?.length) {
    return [];
  }
  return initial.map((row, index) => ({
    id: `extra-ref-initial-${index}-${row.path}`,
    age: row.age,
    path: row.path,
    previewUrl: "",
    uploading: false,
    uploadError: "",
  }));
}

function createSupportingPhotoSlots(
  initial: SupportingPhoto[] | undefined,
): Record<string, SupportingPhotoSlot[]> {
  const slots: Record<string, SupportingPhotoSlot[]> = {};
  const indexByField = new Map<string, number>();

  if (!initial?.length) {
    return slots;
  }

  for (const row of initial) {
    const idx = indexByField.get(row.fieldKey) ?? 0;
    indexByField.set(row.fieldKey, idx + 1);
    slots[row.fieldKey] = [
      ...(slots[row.fieldKey] ?? []),
      {
        id: `supporting-initial-${row.fieldKey}-${idx}-${row.path}`,
        fieldKey: row.fieldKey,
        path: row.path,
        previewUrl: "",
        uploading: false,
        uploadError: "",
      },
    ];
  }

  return slots;
}

interface NewRequestFormProps {
  requestId?: string;
  initialDoctorName?: string;
  initialFormData?: Record<string, string>;
  initialYoungPhotoPath?: string;
  initialCurrentPhotoPath?: string;
  initialJourneyAudioPath?: string;
  initialAdditionalReferencePhotos?: AdditionalReferencePhoto[];
  initialSupportingPhotos?: SupportingPhoto[];
  /** Element id to scroll to on open, e.g. when "Submit now" on the draft page found a gap. */
  focusTarget?: string;
}

export function NewRequestForm(props: NewRequestFormProps) {
  const snapshotKey = `doctor-request-form:${props.requestId ?? "new"}`;
  const [restored, setRestored] = useState<FormSnapshot | null>(null);
  const [fallbackRequestId] = useState(() => crypto.randomUUID());

  useEffect(() => {
    setRestored(readFormSnapshot(snapshotKey));
  }, [snapshotKey]);

  if (!restored) {
    return (
      <NewRequestFormInner
        key="fresh"
        {...props}
        clientRequestId={fallbackRequestId}
        snapshotKey={snapshotKey}
      />
    );
  }

  return (
    <NewRequestFormInner
      key="restored"
      requestId={props.requestId}
      initialDoctorName={restored.formValues.doctor_name ?? props.initialDoctorName}
      initialFormData={restored.formValues}
      initialYoungPhotoPath={restored.youngPhotoPath}
      initialCurrentPhotoPath={restored.currentPhotoPath}
      initialJourneyAudioPath={restored.journeyAudioPath}
      initialAdditionalReferencePhotos={restored.additionalReferencePhotos}
      initialSupportingPhotos={restored.supportingPhotos}
      initialJourneyInputMode={restored.journeyInputMode}
      focusTarget={props.focusTarget}
      clientRequestId={restored.clientRequestId || fallbackRequestId}
      snapshotKey={snapshotKey}
      wasRestored
    />
  );
}

function NewRequestFormInner({
  requestId,
  initialDoctorName,
  initialFormData,
  initialYoungPhotoPath = "",
  initialCurrentPhotoPath = "",
  initialJourneyAudioPath = "",
  initialAdditionalReferencePhotos,
  initialSupportingPhotos,
  initialJourneyInputMode,
  focusTarget,
  clientRequestId,
  snapshotKey,
  wasRestored = false,
}: NewRequestFormProps & {
  initialJourneyInputMode?: "text" | "audio";
  clientRequestId: string;
  snapshotKey: string;
  wasRestored?: boolean;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitIntent, setSubmitIntent] = useState<"draft" | "final" | null>(null);
  const [isAutofilling, setIsAutofilling] = useState(false);
  const [error, setError] = useState("");
  const [autofillError, setAutofillError] = useState("");
  const [autofillWarnings, setAutofillWarnings] = useState<string[]>([]);
  const [suggestedKeys, setSuggestedKeys] = useState<string[]>([]);
  const [formValues, setFormValues] = useState<Record<string, string>>(() =>
    buildInitialFormValues(initialDoctorName, initialFormData),
  );
  const [youngPhotoPreviewUrl, setYoungPhotoPreviewUrl] = useState("");
  const [currentPhotoPreviewUrl, setCurrentPhotoPreviewUrl] = useState("");
  const [youngPhotoPath, setYoungPhotoPath] = useState(initialYoungPhotoPath);
  const [currentPhotoPath, setCurrentPhotoPath] = useState(initialCurrentPhotoPath);
  const [journeyAudioPath, setJourneyAudioPath] = useState(initialJourneyAudioPath);
  const [youngUploading, setYoungUploading] = useState(false);
  const [currentUploading, setCurrentUploading] = useState(false);
  const [audioUploading, setAudioUploading] = useState(false);
  const [youngUploadError, setYoungUploadError] = useState("");
  const [currentUploadError, setCurrentUploadError] = useState("");
  const [audioUploadError, setAudioUploadError] = useState("");
  const youngAssetRef = useRef({ path: initialYoungPhotoPath, error: "" });
  const currentAssetRef = useRef({ path: initialCurrentPhotoPath, error: "" });
  const audioAssetRef = useRef({ path: initialJourneyAudioPath, error: "" });
  const uploadGeneration = useRef<Record<string, number>>({});
  const inflightUploads = useRef<Map<string, Promise<void>>>(new Map());
  const pendingRetries = useRef<Map<string, () => void>>(new Map());
  const [photoLimitNotice, setPhotoLimitNotice] = useState("");
  const [extraReferenceSlots, setExtraReferenceSlotsState] = useState<ExtraReferenceSlot[]>(() =>
    createExtraReferenceSlots(initialAdditionalReferencePhotos),
  );
  const extraSlotsRef = useRef(extraReferenceSlots);
  const setExtraReferenceSlots = (
    updater: ExtraReferenceSlot[] | ((current: ExtraReferenceSlot[]) => ExtraReferenceSlot[]),
  ) => {
    setExtraReferenceSlotsState((current) => {
      const next = typeof updater === "function" ? updater(current) : updater;
      extraSlotsRef.current = next;
      return next;
    });
  };
  const [supportingPhotoSlots, setSupportingPhotoSlotsState] = useState<
    Record<string, SupportingPhotoSlot[]>
  >(() => createSupportingPhotoSlots(initialSupportingPhotos));
  const supportingSlotsRef = useRef(supportingPhotoSlots);
  const setSupportingPhotoSlots = (
    updater:
      | Record<string, SupportingPhotoSlot[]>
      | ((
          current: Record<string, SupportingPhotoSlot[]>,
        ) => Record<string, SupportingPhotoSlot[]>),
  ) => {
    setSupportingPhotoSlotsState((current) => {
      const next = typeof updater === "function" ? updater(current) : updater;
      supportingSlotsRef.current = next;
      return next;
    });
  };
  const [journeyInputMode, setJourneyInputMode] = useState<"text" | "audio">(() => {
    if (initialJourneyInputMode) {
      return initialJourneyInputMode;
    }
    if ((initialFormData?.personal_journey ?? "").trim()) {
      return "text";
    }
    if (initialJourneyAudioPath) {
      return "audio";
    }
    return "audio";
  });

  const activeFields = useMemo(
    () =>
      REQUEST_FORM_FIELDS.filter(
        (field) => field.active !== false && field.key !== "personal_journey",
      ),
    [],
  );

  const updateFieldValue = (key: string, value: string) => {
    setFormValues((current) => ({
      ...current,
      [key]: value,
    }));
  };

  const focusField = (name: string) => {
    const field = formRef.current?.elements.namedItem(name);
    if (field instanceof HTMLElement) {
      field.focus();
    }
  };

  const [missingDialogItems, setMissingDialogItems] = useState<MissingItem[]>([]);
  const [photoWarningGaps, setPhotoWarningGaps] = useState<RecommendedPhotoGap[]>([]);
  // Red borders on missing fields: on after the first blocked Submit (or when the draft page
  // sent the MR here to fix something).
  const [showMissingMarks, setShowMissingMarks] = useState(Boolean(focusTarget));
  const skipPhotoWarningRef = useRef(false);
  const draftButtonRef = useRef<HTMLButtonElement>(null);
  const finalButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!focusTarget) {
      return;
    }
    // Wait a moment for the form (and restored photos) to lay out.
    const timer = window.setTimeout(() => goToTarget(focusTarget), 400);
    return () => window.clearTimeout(timer);
  }, [focusTarget]);

  // An uploading photo counts as present: the submit waits for uploads to finish anyway.
  const completenessInput: CompletenessInput = {
    doctorName: formValues.doctor_name ?? "",
    values: formValues,
    hasYoungPhoto: Boolean(youngPhotoPath || youngUploading),
    hasCurrentPhoto: Boolean(currentPhotoPath || currentUploading),
    supportingPhotoFieldKeys: Object.entries(supportingPhotoSlots)
      .filter(([, slots]) => slots.some((slot) => slot.path || slot.uploading))
      .map(([fieldKey]) => fieldKey),
  };
  const missingTargets = new Set(
    showMissingMarks ? findMissingRequiredItems(completenessInput).map((item) => item.target) : [],
  );
  /** Marks a field red while it is still missing. */
  const invalidProps = (target: string) =>
    missingTargets.has(target) ? ({ "aria-invalid": true } as const) : {};

  const snapshotBody = useMemo(
    () =>
      JSON.stringify({
        clientRequestId,
        formValues,
        journeyInputMode,
        youngPhotoPath,
        currentPhotoPath,
        journeyAudioPath,
        additionalReferencePhotos: extraReferenceSlots
          .filter((slot) => slot.path || slot.age.trim())
          .map((slot) => ({ path: slot.path, age: slot.age })),
        supportingPhotos: Object.entries(supportingPhotoSlots).flatMap(([fieldKey, slots]) =>
          slots.filter((slot) => slot.path).map((slot) => ({ fieldKey, path: slot.path })),
        ),
      }),
    [
      clientRequestId,
      formValues,
      journeyInputMode,
      youngPhotoPath,
      currentPhotoPath,
      journeyAudioPath,
      extraReferenceSlots,
      supportingPhotoSlots,
    ],
  );
  const initialSnapshotBody = useRef(snapshotBody);

  useEffect(() => {
    if (!wasRestored && snapshotBody === initialSnapshotBody.current) {
      return;
    }
    writeFormSnapshot(snapshotKey, { ...JSON.parse(snapshotBody), savedAt: Date.now() });
  }, [snapshotBody, snapshotKey, wasRestored]);

  useEffect(() => {
    return () => {
      if (youngPhotoPreviewUrl) {
        URL.revokeObjectURL(youngPhotoPreviewUrl);
      }
      if (currentPhotoPreviewUrl) {
        URL.revokeObjectURL(currentPhotoPreviewUrl);
      }
    };
  }, [currentPhotoPreviewUrl, youngPhotoPreviewUrl]);

  useEffect(() => {
    return () => {
      for (const slot of extraSlotsRef.current) {
        if (slot.previewUrl.startsWith("blob:")) {
          URL.revokeObjectURL(slot.previewUrl);
        }
      }
      for (const slots of Object.values(supportingSlotsRef.current)) {
        for (const slot of slots) {
          if (slot.previewUrl.startsWith("blob:")) {
            URL.revokeObjectURL(slot.previewUrl);
          }
        }
      }
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const supabase = createClient();

    async function signRequestAssetPath(path: string): Promise<string | null> {
      const { data, error } = await supabase.storage
        .from("request-assets")
        .createSignedUrl(path, 60 * 60);
      if (error || !data?.signedUrl) {
        return null;
      }
      return data.signedUrl;
    }

    void (async () => {
      if (initialYoungPhotoPath) {
        const url = await signRequestAssetPath(initialYoungPhotoPath);
        if (!cancelled && url) {
          setYoungPhotoPreviewUrl((prev) => (prev.startsWith("blob:") ? prev : url));
        }
      }
      if (initialCurrentPhotoPath) {
        const url = await signRequestAssetPath(initialCurrentPhotoPath);
        if (!cancelled && url) {
          setCurrentPhotoPreviewUrl((prev) => (prev.startsWith("blob:") ? prev : url));
        }
      }

      const extraFromServer = createExtraReferenceSlots(initialAdditionalReferencePhotos);
      if (extraFromServer.some((s) => s.path && !s.previewUrl)) {
        const signedExtras = await Promise.all(
          extraFromServer.map(async (slot) => {
            if (!slot.path || slot.previewUrl) {
              return slot;
            }
            const url = await signRequestAssetPath(slot.path);
            return url ? { ...slot, previewUrl: url } : slot;
          }),
        );
        if (!cancelled) {
          setExtraReferenceSlots((prev) =>
            prev.map((slot) => {
              if (!slot.path || slot.previewUrl || slot.uploading) {
                return slot;
              }
              const match = signedExtras.find((s) => s.id === slot.id);
              return match?.previewUrl ? { ...slot, previewUrl: match.previewUrl } : slot;
            }),
          );
        }
      }

      const supportingFromServer = createSupportingPhotoSlots(initialSupportingPhotos);
      const supportingKeys = Object.keys(supportingFromServer);
      if (supportingKeys.length > 0) {
        const signedSupporting: Record<string, SupportingPhotoSlot[]> = {};
        for (const key of supportingKeys) {
          signedSupporting[key] = await Promise.all(
            (supportingFromServer[key] ?? []).map(async (slot) => {
              if (!slot.path || slot.previewUrl) {
                return slot;
              }
              const url = await signRequestAssetPath(slot.path);
              return url ? { ...slot, previewUrl: url } : slot;
            }),
          );
        }
        if (!cancelled) {
          setSupportingPhotoSlots((prev) => {
            const next = { ...prev };
            for (const fieldKey of Object.keys(signedSupporting)) {
              const prevSlots = prev[fieldKey] ?? [];
              next[fieldKey] = prevSlots.map((slot) => {
                if (!slot.path || slot.previewUrl || slot.uploading) {
                  return slot;
                }
                const match = signedSupporting[fieldKey]?.find((s) => s.id === slot.id);
                return match?.previewUrl ? { ...slot, previewUrl: match.previewUrl } : slot;
              });
            }
            return next;
          });
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    initialYoungPhotoPath,
    initialCurrentPhotoPath,
    initialAdditionalReferencePhotos,
    initialSupportingPhotos,
  ]);

  const updatePreviewUrl = (
    file: File | undefined,
    currentPreviewUrl: string,
    setPreviewUrl: (value: string) => void,
  ) => {
    if (currentPreviewUrl) {
      URL.revokeObjectURL(currentPreviewUrl);
    }

    if (!file) {
      setPreviewUrl("");
      return;
    }

    setPreviewUrl(URL.createObjectURL(file));
  };

  const rememberUpload = (key: string, task: Promise<void>) => {
    const tracked = task.finally(() => {
      if (inflightUploads.current.get(key) === tracked) {
        inflightUploads.current.delete(key);
      }
    });
    inflightUploads.current.set(key, tracked);
  };

  const forgetUpload = (key: string) => {
    uploadGeneration.current[key] = (uploadGeneration.current[key] ?? 0) + 1;
    pendingRetries.current.delete(key);
  };

  const storePickedFile = (
    key: string,
    file: File | undefined,
    label: string,
    prefix: string,
    onStart: () => void,
    onSuccess: (path: string) => void,
    onError: (message: string) => void,
  ) => {
    forgetUpload(key);
    if (!file || file.size <= 0) {
      onError("");
      return;
    }

    const send = (ready: File) => {
      const generation = (uploadGeneration.current[key] ?? 0) + 1;
      uploadGeneration.current[key] = generation;
      pendingRetries.current.delete(key);
      onStart();
      rememberUpload(
        key,
        (async () => {
          try {
            const path = await uploadRequestAsset(ready, prefix, label);
            if (uploadGeneration.current[key] === generation) {
              onSuccess(path);
            }
          } catch (uploadError) {
            if (uploadGeneration.current[key] !== generation) {
              return;
            }
            if (isRetryableUploadError(uploadError)) {
              pendingRetries.current.set(key, () => send(ready));
            }
            onError(
              uploadError instanceof Error ? uploadError.message : `Couldn't upload the ${label}.`,
            );
          }
        })(),
      );
    };

    const readGeneration = (uploadGeneration.current[key] ?? 0) + 1;
    uploadGeneration.current[key] = readGeneration;
    onStart();
    rememberUpload(
      key,
      (async () => {
        try {
          const ready = await readRequestFile(file, label);
          if (uploadGeneration.current[key] === readGeneration) {
            send(ready);
          }
        } catch (readError) {
          if (uploadGeneration.current[key] === readGeneration) {
            onError(readError instanceof Error ? readError.message : `Couldn't open the ${label}.`);
          }
        }
      })(),
    );
  };

  const retryFailedUploads = () => {
    const retries = [...pendingRetries.current.values()];
    pendingRetries.current.clear();
    for (const retry of retries) {
      retry();
    }
  };

  const waitForUploads = async () => {
    while (inflightUploads.current.size > 0) {
      await Promise.all([...inflightUploads.current.values()]);
    }
  };

  useEffect(() => {
    const retryWhenBack = () => {
      if (document.visibilityState === "visible" && navigator.onLine) {
        retryFailedUploads();
      }
    };
    window.addEventListener("online", retryWhenBack);
    document.addEventListener("visibilitychange", retryWhenBack);
    return () => {
      window.removeEventListener("online", retryWhenBack);
      document.removeEventListener("visibilitychange", retryWhenBack);
    };
  });

  const handleYoungPhotoChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    updatePreviewUrl(file, youngPhotoPreviewUrl, setYoungPhotoPreviewUrl);
    storePickedFile(
      "young",
      file,
      "younger photo",
      "young-photo",
      () => {
        setYoungUploading(true);
        setYoungUploadError("");
      },
      (path) => {
        youngAssetRef.current = { path, error: "" };
        setYoungPhotoPath(path);
        setYoungUploading(false);
      },
      (message) => {
        youngAssetRef.current = { path: "", error: message };
        setYoungPhotoPath("");
        setYoungUploadError(message);
        setYoungUploading(false);
      },
    );
  };

  const handleCurrentPhotoChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    updatePreviewUrl(file, currentPhotoPreviewUrl, setCurrentPhotoPreviewUrl);
    storePickedFile(
      "current",
      file,
      "current photo",
      "current-photo",
      () => {
        setCurrentUploading(true);
        setCurrentUploadError("");
      },
      (path) => {
        currentAssetRef.current = { path, error: "" };
        setCurrentPhotoPath(path);
        setCurrentUploading(false);
      },
      (message) => {
        currentAssetRef.current = { path: "", error: message };
        setCurrentPhotoPath("");
        setCurrentUploadError(message);
        setCurrentUploading(false);
      },
    );
  };

  const handleJourneyAudioChange = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    storePickedFile(
      "audio",
      file,
      "journey audio",
      "journey-audio",
      () => {
        setAudioUploading(true);
        setAudioUploadError("");
      },
      (path) => {
        audioAssetRef.current = { path, error: "" };
        setJourneyAudioPath(path);
        setAudioUploading(false);
      },
      (message) => {
        audioAssetRef.current = { path: "", error: message };
        setJourneyAudioPath("");
        setAudioUploadError(message);
        setAudioUploading(false);
      },
    );
  };

  const removeExtraReferenceSlot = (id: string) => {
    forgetUpload(`extra:${id}`);
    setExtraReferenceSlots((current) => {
      const slot = current.find((s) => s.id === id);
      if (slot?.previewUrl) {
        URL.revokeObjectURL(slot.previewUrl);
      }
      return current.filter((s) => s.id !== id);
    });
  };

  const addExtraReferencePhotos = (files: File[]) => {
    const room = MAX_ADDITIONAL_REFERENCE_PHOTOS - extraReferenceSlots.length;
    const accepted = files.slice(0, Math.max(0, room));
    setPhotoLimitNotice(
      files.length > accepted.length
        ? `Only ${MAX_ADDITIONAL_REFERENCE_PHOTOS} optional photos are allowed, so ${files.length - accepted.length} were not added.`
        : "",
    );
    const ids = accepted.map(() => crypto.randomUUID());
    setExtraReferenceSlots((current) => [
      ...current,
      ...ids.map((id) => ({
        id,
        age: "",
        path: "",
        previewUrl: "",
        uploading: false,
        uploadError: "",
      })),
    ]);
    accepted.forEach((file, index) => handleExtraReferenceFileChange(ids[index], file));
  };

  const updateExtraReferenceAge = (id: string, age: string) => {
    setExtraReferenceSlots((current) =>
      current.map((s) => (s.id === id ? { ...s, age } : s)),
    );
  };

  const handleExtraReferenceFileChange = (id: string, file: File | undefined) => {
    setExtraReferenceSlots((current) =>
      current.map((slot) => {
        if (slot.id !== id) {
          return slot;
        }
        if (slot.previewUrl) {
          URL.revokeObjectURL(slot.previewUrl);
        }
        if (!file || file.size === 0) {
          return { ...slot, path: "", previewUrl: "", uploading: false, uploadError: "" };
        }
        return {
          ...slot,
          path: "",
          previewUrl: URL.createObjectURL(file),
          uploading: true,
          uploadError: "",
        };
      }),
    );
    if (!file || file.size === 0) {
      forgetUpload(`extra:${id}`);
      return;
    }
    storePickedFile(
      `extra:${id}`,
      file,
      "optional photo",
      "reference-extra",
      () => {
        setExtraReferenceSlots((current) =>
          current.map((slot) =>
            slot.id === id ? { ...slot, uploading: true, uploadError: "" } : slot,
          ),
        );
      },
      (storedPath) => {
        setExtraReferenceSlots((current) =>
          current.map((slot) =>
            slot.id === id
              ? { ...slot, path: storedPath, uploading: false, uploadError: "" }
              : slot,
          ),
        );
      },
      (message) => {
        setExtraReferenceSlots((current) =>
          current.map((slot) =>
            slot.id === id
              ? { ...slot, path: "", uploading: false, uploadError: message }
              : slot,
          ),
        );
      },
    );
  };

  const removeSupportingPhotoSlot = (fieldKey: string, id: string) => {
    forgetUpload(`supporting:${id}`);
    setSupportingPhotoSlots((current) => {
      const slot = current[fieldKey]?.find((s) => s.id === id);
      if (slot?.previewUrl) {
        URL.revokeObjectURL(slot.previewUrl);
      }
      return {
        ...current,
        [fieldKey]: (current[fieldKey] ?? []).filter((s) => s.id !== id),
      };
    });
  };

  const addSupportingPhotos = (fieldKey: string, files: File[]) => {
    const room = MAX_SUPPORTING_PHOTOS_PER_FIELD - (supportingPhotoSlots[fieldKey]?.length ?? 0);
    const accepted = files.slice(0, Math.max(0, room));
    setPhotoLimitNotice(
      files.length > accepted.length
        ? `Only ${MAX_SUPPORTING_PHOTOS_PER_FIELD} images are allowed per answer, so ${files.length - accepted.length} were not added.`
        : "",
    );
    const ids = accepted.map(() => crypto.randomUUID());
    setSupportingPhotoSlots((current) => ({
      ...current,
      [fieldKey]: [
        ...(current[fieldKey] ?? []),
        ...ids.map((id) => ({
          id,
          fieldKey,
          path: "",
          previewUrl: "",
          uploading: false,
          uploadError: "",
        })),
      ],
    }));
    accepted.forEach((file, index) => handleSupportingPhotoFileChange(fieldKey, ids[index], file));
  };

  const handleSupportingPhotoFileChange = (
    fieldKey: string,
    id: string,
    file: File | undefined,
  ) => {
    setSupportingPhotoSlots((current) => ({
      ...current,
      [fieldKey]: (current[fieldKey] ?? []).map((slot) => {
        if (slot.id !== id) {
          return slot;
        }
        if (slot.previewUrl) {
          URL.revokeObjectURL(slot.previewUrl);
        }
        if (!file || file.size === 0) {
          return { ...slot, path: "", previewUrl: "", uploading: false, uploadError: "" };
        }
        return {
          ...slot,
          path: "",
          previewUrl: URL.createObjectURL(file),
          uploading: true,
          uploadError: "",
        };
      }),
    }));
    if (!file || file.size === 0) {
      forgetUpload(`supporting:${id}`);
      return;
    }
    const label = getSupportingPhotoConfig(fieldKey)?.label ?? "supporting photo";
    storePickedFile(
      `supporting:${id}`,
      file,
      label,
      `supporting-${fieldKey}`,
      () => {
        setSupportingPhotoSlots((current) => ({
          ...current,
          [fieldKey]: (current[fieldKey] ?? []).map((slot) =>
            slot.id === id ? { ...slot, uploading: true, uploadError: "" } : slot,
          ),
        }));
      },
      (storedPath) => {
        setSupportingPhotoSlots((current) => ({
          ...current,
          [fieldKey]: (current[fieldKey] ?? []).map((slot) =>
            slot.id === id
              ? { ...slot, path: storedPath, uploading: false, uploadError: "" }
              : slot,
          ),
        }));
      },
      (message) => {
        setSupportingPhotoSlots((current) => ({
          ...current,
          [fieldKey]: (current[fieldKey] ?? []).map((slot) =>
            slot.id === id ? { ...slot, path: "", uploading: false, uploadError: message } : slot,
          ),
        }));
      },
    );
  };

  const handleResumeUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const resume = event.target.files?.[0];
    if (!resume || isAutofilling) {
      return;
    }

    setIsAutofilling(true);
    setAutofillError("");
    setAutofillWarnings([]);

    try {
      const payload = new FormData();
      payload.set("resume", resume);

      const response = await fetch("/api/resume-autofill", {
        method: "POST",
        body: payload,
      });

      const result = (await response.json()) as {
        error?: string;
        values?: Record<string, string>;
        suggestedKeys?: string[];
        warnings?: string[];
      };

      if (!response.ok || !result.values) {
        throw new Error(result.error ?? "Failed to extract resume details.");
      }

      setFormValues((current) => {
        const nextValues = { ...current };

        for (const [key, value] of Object.entries(result.values ?? {})) {
          if (typeof value === "string" && value.trim().length > 0) {
            nextValues[key] = value;
          }
        }

        return nextValues;
      });

      setSuggestedKeys(result.suggestedKeys ?? []);
      setAutofillWarnings(result.warnings ?? []);
    } catch (autofillIssue) {
      setAutofillError(
        autofillIssue instanceof Error
          ? autofillIssue.message
          : "Failed to extract resume details.",
      );
    } finally {
      setIsAutofilling(false);
      event.target.value = "";
    }
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSubmitting) {
      return;
    }

    const submitEvent = event.nativeEvent as SubmitEvent;
    const submitter = submitEvent.submitter as HTMLButtonElement | null;
    const intent = submitter?.value === "draft" ? "draft" : "final";

    setIsSubmitting(true);
    setSubmitIntent(intent);
    setError("");

    const form = event.currentTarget;
    const formData = new FormData(form);
    const doctorName = String(formData.get("doctor_name") ?? "").trim();

    // A draft only needs a name. A final submit lists everything missing in a popup below.
    if (intent === "draft" && !doctorName) {
      setError("Please enter the doctor's full name.");
      setIsSubmitting(false);
      setSubmitIntent(null);
      focusField("doctor_name");
      return;
    }

    const extrasWithPhoto = extraReferenceSlots.filter(
      (slot) => slot.path || slot.uploading || slot.uploadError,
    );
    if (extrasWithPhoto.length > MAX_ADDITIONAL_REFERENCE_PHOTOS) {
      setError(
        `You can add at most ${MAX_ADDITIONAL_REFERENCE_PHOTOS} optional photos (${MAX_REFERENCE_PHOTOS_TOTAL} reference photos in total).`,
      );
      setIsSubmitting(false);
      setSubmitIntent(null);
      return;
    }

    for (const slot of extraReferenceSlots) {
      const hasImage = Boolean(slot.path || slot.uploading || slot.uploadError);
      const hasAge = Boolean(String(slot.age).trim());
      if (hasImage !== hasAge) {
        setError("Each optional reference photo needs both an age and an image.");
        setIsSubmitting(false);
        setSubmitIntent(null);
        return;
      }
    }

    for (const [fieldKey, slots] of Object.entries(supportingPhotoSlots)) {
      const config = getSupportingPhotoConfig(fieldKey);
      const slotsWithPhoto = slots.filter(
        (slot) => slot.path || slot.uploading || slot.uploadError,
      );
      if (slotsWithPhoto.length > MAX_SUPPORTING_PHOTOS_PER_FIELD) {
        setError(
          `You can add at most ${MAX_SUPPORTING_PHOTOS_PER_FIELD} supporting photos for ${config?.label ?? "one question"}.`,
        );
        setIsSubmitting(false);
        setSubmitIntent(null);
        return;
      }

    }

    if (intent === "final") {
      // Everything missing at once, in one popup, instead of one error at a time.
      const missing = findMissingRequiredItems(completenessInput);
      if (missing.length > 0) {
        setShowMissingMarks(true);
        setMissingDialogItems(missing);
        capture("request_submit_blocked_missing", {
          missing: missing.map((item) => item.key),
          editing_draft: Boolean(requestId),
        });
        setIsSubmitting(false);
        setSubmitIntent(null);
        return;
      }

      // Soft warning for recommended photos; "Submit anyway" comes back here with the skip set.
      if (!skipPhotoWarningRef.current) {
        const gaps = findMissingRecommendedPhotos(completenessInput);
        if (gaps.length > 0) {
          setPhotoWarningGaps(gaps);
          capture("request_photo_warning_shown", {
            missing_photos: gaps.map((gap) => gap.fieldKey),
            editing_draft: Boolean(requestId),
          });
          setIsSubmitting(false);
          setSubmitIntent(null);
          return;
        }
      }
      skipPhotoWarningRef.current = false;
    }

    try {
      retryFailedUploads();
      await waitForUploads();

      const storedYoungPath = youngAssetRef.current.path;
      const storedCurrentPath = currentAssetRef.current.path;
      const storedAudioPath = journeyInputMode === "audio" ? audioAssetRef.current.path : "";
      const uploadProblem =
        youngAssetRef.current.error ||
        currentAssetRef.current.error ||
        (journeyInputMode === "audio" ? audioAssetRef.current.error : "") ||
        extraSlotsRef.current.find((slot) => slot.uploadError)?.uploadError ||
        Object.values(supportingSlotsRef.current)
          .flat()
          .find((slot) => slot.uploadError)?.uploadError ||
        "";

      if (uploadProblem) {
        setError(uploadProblem);
        setIsSubmitting(false);
        setSubmitIntent(null);
        return;
      }

      if (intent === "final" && !storedYoungPath) {
        setError("Please upload a younger photo.");
        setIsSubmitting(false);
        setSubmitIntent(null);
        focusField("young_photo");
        return;
      }

      if (intent === "final" && !storedCurrentPath) {
        setError("Please upload a current photo.");
        setIsSubmitting(false);
        setSubmitIntent(null);
        focusField("current_photo");
        return;
      }

      const resolvedAdditionalReferencePhotos: AdditionalReferencePhoto[] = [];
      for (const slot of extraSlotsRef.current) {
        if (slot.path && slot.age.trim()) {
          resolvedAdditionalReferencePhotos.push({ path: slot.path, age: slot.age.trim() });
        }
      }

      const resolvedSupportingPhotos: SupportingPhoto[] = [];
      for (const [fieldKey, slots] of Object.entries(supportingSlotsRef.current)) {
        for (const slot of slots) {
          if (slot.path) {
            resolvedSupportingPhotos.push({ fieldKey, path: slot.path });
          }
        }
      }

      formData.delete("young_photo");
      formData.delete("current_photo");
      formData.delete("journey_audio");

      if (journeyInputMode === "text") {
        formData.delete("journey_audio_path");
      } else {
        formData.delete("field_personal_journey");
      }

      formData.set(
        "additional_reference_photos_json",
        JSON.stringify(resolvedAdditionalReferencePhotos),
      );

      formData.set("supporting_photos_json", JSON.stringify(resolvedSupportingPhotos));

      formData.set(
        "asset_paths_json",
        JSON.stringify(
          [
            storedYoungPath,
            storedCurrentPath,
            ...resolvedAdditionalReferencePhotos.map((p) => p.path),
            ...resolvedSupportingPhotos.map((p) => p.path),
            storedAudioPath,
          ].filter(Boolean),
        ),
      );

      if (requestId) {
        formData.set("request_id", requestId);
      } else {
        formData.set("client_request_id", clientRequestId);
      }

      if (storedYoungPath) {
        formData.set("young_photo_path", storedYoungPath);
      } else {
        formData.delete("young_photo_path");
      }

      if (storedCurrentPath) {
        formData.set("current_photo_path", storedCurrentPath);
      } else {
        formData.delete("current_photo_path");
      }

      if (storedAudioPath) {
        formData.set("journey_audio_path", storedAudioPath);
      } else {
        formData.delete("journey_audio_path");
      }

      const save = () =>
        intent === "draft" ? saveRequestDraftAction(formData) : submitRequestAction(formData);
      let result: Awaited<ReturnType<typeof save>> | null = null;
      for (const delay of SAVE_RETRY_DELAYS_MS) {
        if (delay) {
          await new Promise((resolve) => setTimeout(resolve, delay));
        }
        try {
          result = await save();
          break;
        } catch (saveError) {
          if (!isConnectionError(saveError) || delay === SAVE_RETRY_DELAYS_MS.at(-1)) {
            throw saveError;
          }
        }
      }
      if (!result) {
        throw new Error("Failed to save the request.");
      }
      clearFormSnapshot(snapshotKey);
      setIsSubmitting(false);
      setSubmitIntent(null);
      router.push(result.redirectTo);
      router.refresh();
    } catch (submissionError) {
      const message =
        submissionError instanceof Error ? submissionError.message : "Failed to save the request.";
      setError(
        isConnectionError(submissionError)
          ? "The connection dropped and the request was not saved yet. Everything is still on this page, including your photos. Tap Save again when you have signal."
          : message,
      );
      setIsSubmitting(false);
      setSubmitIntent(null);
    }
  };

  const isEditingDraft = Boolean(requestId);

  const renderSupportingPhotoSection = (fieldKey: string) => {
    if (!SUPPORTING_PHOTO_FIELD_CONFIGS.some((item) => item.fieldKey === fieldKey)) {
      return null;
    }

    const slots = supportingPhotoSlots[fieldKey] ?? [];
    const highlight = getSupportingPhotoConfig(fieldKey)?.highlight;
    const hasAttachedPhoto = slots.some((slot) => slot.path || slot.uploading);

    return (
      <div
        id={supportingPhotoTargetId(fieldKey)}
        className={
          highlight && !hasAttachedPhoto
            ? "mt-3 rounded-sm border border-amber-300 bg-amber-50 px-3 py-3 dark:border-amber-500/40 dark:bg-amber-500/10"
            : "mt-3 rounded-sm bg-muted/20 px-3 py-2.5"
        }
      >
        {highlight ? (
          hasAttachedPhoto ? (
            <p className="mb-2 flex items-center gap-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
              <CheckCircle2Icon className="size-3.5" />
              Photo added. This will help make a better video.
            </p>
          ) : (
            <div className="mb-2 flex items-start gap-2.5">
              <CameraIcon className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-400" />
              <div className="space-y-0.5">
                <p className="text-sm font-medium text-amber-900 dark:text-amber-200">
                  {highlight.title}{" "}
                  <span className="text-xs font-normal uppercase tracking-[0.08em]">
                    · Recommended
                  </span>
                </p>
                <p className="text-xs leading-5 text-amber-900/80 dark:text-amber-200/80">
                  {highlight.message}
                </p>
              </div>
            </div>
          )
        ) : null}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">
            {highlight ? "Images for this answer" : "Optional images for this answer"}
            {` · ${slots.length} of ${MAX_SUPPORTING_PHOTOS_PER_FIELD}. You can select several at once.`}
          </p>
          <MultiImagePickerButton
            label={slots.length > 0 ? "Add more images" : "Add images"}
            variant={highlight && !hasAttachedPhoto ? "outline" : "ghost"}
            className="h-8 shrink-0 gap-1.5 px-2 text-xs"
            onFiles={(files) => addSupportingPhotos(fieldKey, files)}
            disabled={isSubmitting || slots.length >= MAX_SUPPORTING_PHOTOS_PER_FIELD}
          />
        </div>

        {slots.length > 0 ? (
          <ul className="mt-2 space-y-2">
            {slots.map((slot, index) => (
              <li key={slot.id} className="rounded-sm border bg-background p-3">
                <div className="grid gap-3 sm:grid-cols-[72px_minmax(0,1fr)_32px] sm:items-center">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium text-muted-foreground">
                      Image {index + 1}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 shrink-0 text-muted-foreground hover:text-destructive sm:hidden"
                      onClick={() => removeSupportingPhotoSlot(fieldKey, slot.id)}
                      disabled={isSubmitting}
                      aria-label="Remove supporting image"
                    >
                      <Trash2Icon className="size-3.5" />
                    </Button>
                  </div>
                  <div className="grid min-w-0 gap-3 sm:grid-cols-[56px_minmax(0,1fr)] sm:items-center">
                    <div className="h-14 w-14 overflow-hidden rounded-sm border bg-muted">
                      {slot.previewUrl ? (
                        <img
                          src={slot.previewUrl}
                          alt=""
                          className="h-full w-full object-cover"
                        />
                      ) : null}
                    </div>
                    <div className="min-w-0">
                      {slot.uploading ? (
                        <p className="mb-1 text-xs text-muted-foreground">Uploading image…</p>
                      ) : null}
                      {slot.uploadError ? (
                        <p className="mb-1 text-xs text-destructive">{slot.uploadError}</p>
                      ) : null}
                      {slot.path && !slot.uploading ? (
                        <p className="mb-1 text-xs text-muted-foreground">
                          Image saved. Choose a new file only to replace it.
                        </p>
                      ) : null}
                      <Input
                        id={`supporting_file_${slot.id}`}
                        type="file"
                        accept={PHOTO_ACCEPT}
                        disabled={isSubmitting}
                        className="h-auto min-h-10 w-full py-2 text-sm"
                        onChange={(event) =>
                          handleSupportingPhotoFileChange(fieldKey, slot.id, event.target.files?.[0])
                        }
                      />
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="hidden h-8 w-8 shrink-0 text-muted-foreground hover:text-destructive sm:inline-flex"
                    onClick={() => removeSupportingPhotoSlot(fieldKey, slot.id)}
                    disabled={isSubmitting}
                    aria-label="Remove supporting image"
                  >
                    <Trash2Icon className="size-4" />
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    );
  };

  return (
    <form
      ref={formRef}
      onSubmit={handleSubmit}
      noValidate
      className="space-y-6"
    >
      {wasRestored ? (
        <Alert>
          <AlertCircleIcon />
          <AlertDescription>
            Your unsaved answers and uploaded photos were restored on this device.
          </AlertDescription>
        </Alert>
      ) : null}
      <input type="hidden" name="request_id" value={requestId ?? ""} />
      <input type="hidden" name="existing_young_photo_path" value={initialYoungPhotoPath} />
      <input type="hidden" name="existing_current_photo_path" value={initialCurrentPhotoPath} />
      <input type="hidden" name="existing_journey_audio_path" value={initialJourneyAudioPath} />
      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Request Intake</CardTitle>
          <CardDescription>
            Complete the essentials first, then use resume autofill to speed up the factual fields.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="resume_autofill">Autofill From Resume</Label>
            <p className="text-sm leading-6 text-muted-foreground">
              Upload a PDF, DOCX, TXT, PNG, JPG, or WEBP file and we&apos;ll suggest answers for
              the factual fields. Legacy `.doc` files are not supported yet.
            </p>
          </div>
          <Input
            id="resume_autofill"
            type="file"
            accept=".pdf,.docx,.txt,.png,.jpg,.jpeg,.webp"
            onChange={handleResumeUpload}
            disabled={isAutofilling || isSubmitting}
          />
          <p className="text-sm text-muted-foreground">
            {isAutofilling
              ? "Extracting details from the uploaded resume..."
              : "Suggested values can still be edited before submitting."}
          </p>
          {autofillWarnings.map((warning) => (
            <p key={warning} className="text-sm text-muted-foreground">
              {warning}
            </p>
          ))}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Doctor Details</CardTitle>
          <CardDescription>
            Keep this information factual and easy to verify.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="space-y-2">
            <Label htmlFor="doctor_name">Full Name *</Label>
            <p className="text-sm leading-6 text-muted-foreground">
              Include the preferred prefix such as Dr. or Prof.
            </p>
            <Input
              id="doctor_name"
              name="doctor_name"
              required
              placeholder="Dr. Jane Doe"
              {...invalidProps("doctor_name")}
              value={formValues.doctor_name}
              onChange={(event) => updateFieldValue("doctor_name", event.target.value)}
            />
            {suggestedKeys.includes("doctor_name") ? (
              <p className="text-xs uppercase tracking-[0.08em] text-muted-foreground">
                Suggested from resume
              </p>
            ) : null}
          </div>

          <div className="space-y-2">
            <Label htmlFor="field_doctor_type">Doctor Type *</Label>
            <p className="text-sm leading-6 text-muted-foreground">
              Key opinion leader (KOL), key brand leader (KBL), or a general participant.
            </p>
            <select
              id="field_doctor_type"
              name="field_doctor_type"
              {...invalidProps("field_doctor_type")}
              required
              value={formValues.doctor_type ?? ""}
              onChange={(event) => updateFieldValue("doctor_type", event.target.value)}
              className={selectClassName}
            >
              <option value="" disabled>
                Select doctor type
              </option>
              {DOCTOR_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-2">
            <Label htmlFor="field_video_duration">{VIDEO_DURATION_FIELD.label} *</Label>
            <p className="text-sm leading-6 text-muted-foreground">
              {VIDEO_DURATION_FIELD.description}
            </p>
            <select
              id="field_video_duration"
              name="field_video_duration"
              {...invalidProps("field_video_duration")}
              required
              value={formValues.video_duration ?? ""}
              onChange={(event) => updateFieldValue("video_duration", event.target.value)}
              className={selectClassName}
            >
              <option value="" disabled>
                Select video duration
              </option>
              {VIDEO_DURATION_OPTIONS.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </div>

          <div className="grid gap-5 md:grid-cols-2 md:items-stretch">
            {activeFields.map((field) => {
              const copy = resolveRequestFieldCopy(field, formValues.doctor_type ?? "");
              return (
                <div
                  key={field.key}
                  className={
                    field.type === "textarea"
                      ? "space-y-2 md:col-span-2"
                      : getSupportingPhotoConfig(field.key)
                        ? // Fields with a photo box take the full row so the box doesn't stretch the neighbour.
                          "flex flex-col gap-2 md:col-span-2"
                        : "flex h-full min-h-0 flex-col gap-2"
                  }
                >
                  <Label htmlFor={`field_${field.key}`}>
                    {copy.label}
                    {field.required ? " *" : ""}
                    {suggestedKeys.includes(field.key) ? (
                      <span className="ml-2 text-xs font-normal uppercase tracking-[0.08em] text-muted-foreground">
                        Suggested
                      </span>
                    ) : null}
                  </Label>
                  {field.type === "textarea" ? (
                    <>
                      {copy.description ? (
                        <p className="text-sm leading-6 text-muted-foreground">{copy.description}</p>
                      ) : null}
                      <Textarea
                        id={`field_${field.key}`}
                        name={`field_${field.key}`}
                        {...invalidProps(`field_${field.key}`)}
                        rows={4}
                        required={field.required}
                        placeholder={copy.placeholder}
                        value={formValues[field.key] ?? ""}
                        onChange={(event) => updateFieldValue(field.key, event.target.value)}
                      />
                    </>
                  ) : (
                    <>
                      {copy.description ? (
                        <p className="shrink-0 text-sm leading-6 text-muted-foreground">
                          {copy.description}
                        </p>
                      ) : null}
                      <div className="mt-auto w-full min-w-0">
                        {field.type === "select" ? (
                          <select
                            id={`field_${field.key}`}
                            name={`field_${field.key}`}
                            {...invalidProps(`field_${field.key}`)}
                            required={field.required}
                            value={formValues[field.key] ?? ""}
                            onChange={(event) => updateFieldValue(field.key, event.target.value)}
                            className={selectClassName}
                          >
                            <option value="" disabled>
                              Select {copy.label}
                            </option>
                            {(field.options ?? []).map((option) => (
                              <option key={option} value={option}>
                                {option}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <Input
                            id={`field_${field.key}`}
                            name={`field_${field.key}`}
                            {...invalidProps(`field_${field.key}`)}
                            required={field.required}
                            placeholder={copy.placeholder}
                            value={formValues[field.key] ?? ""}
                            onChange={(event) => updateFieldValue(field.key, event.target.value)}
                          />
                        )}
                      </div>
                    </>
                  )}
                  {renderSupportingPhotoSection(field.key)}
                </div>
              );
            })}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Personal Journey</CardTitle>
          <CardDescription>
            Choose the format that is easiest for the doctor to share.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid gap-3 sm:grid-cols-2">
            <label
              className={`flex min-h-12 items-center gap-3 rounded-sm border px-4 py-3 text-sm transition-colors ${
                journeyInputMode === "audio"
                  ? "border-foreground bg-foreground text-background"
                  : "border-border bg-background"
              }`}
            >
              <input
                type="radio"
                name="journey_input_mode"
                value="audio"
                checked={journeyInputMode === "audio"}
                onChange={() => setJourneyInputMode("audio")}
              />
              Audio note
            </label>
            <label
              className={`flex min-h-12 items-center gap-3 rounded-sm border px-4 py-3 text-sm transition-colors ${
                journeyInputMode === "text"
                  ? "border-foreground bg-foreground text-background"
                  : "border-border bg-background"
              }`}
            >
              <input
                type="radio"
                name="journey_input_mode"
                value="text"
                checked={journeyInputMode === "text"}
                onChange={() => setJourneyInputMode("text")}
              />
              Written answer
            </label>
          </div>

          {journeyInputMode === "audio" ? (
            <div className="space-y-2">
              <Label htmlFor="journey_audio">Upload Audio Note</Label>
              <p className="text-sm leading-6 text-muted-foreground">
                Upload a voice note about the doctor&apos;s journey.
              </p>
              {initialJourneyAudioPath ? (
                <p className="text-sm text-muted-foreground">
                  An audio note is already attached. Upload a new one only if you want to replace
                  it.
                </p>
              ) : null}
              <Input
                id="journey_audio"
                type="file"
                accept="audio/*"
                onChange={handleJourneyAudioChange}
              />
              {audioUploading ? (
                <p className="text-sm text-muted-foreground">Uploading audio…</p>
              ) : null}
              {audioUploadError ? (
                <p className="text-sm text-destructive">{audioUploadError}</p>
              ) : null}
              {journeyAudioPath && !audioUploading && !audioUploadError ? (
                <p className="text-sm text-muted-foreground">Audio saved.</p>
              ) : null}
            </div>
          ) : (
            <div className="space-y-2">
              <Label htmlFor="field_personal_journey">Type Your Answer</Label>
              <Textarea
                id="field_personal_journey"
                name="field_personal_journey"
                rows={5}
                placeholder="Share the moments, challenges, or milestones that shaped your journey."
                value={formValues.personal_journey}
                onChange={(event) => updateFieldValue("personal_journey", event.target.value)}
              />
            </div>
          )}
          {renderSupportingPhotoSection("personal_journey")}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">Reference Photos</CardTitle>
          <CardDescription>
            We need one younger photo and one current photo. You can add up to{" "}
            {MAX_ADDITIONAL_REFERENCE_PHOTOS} optional photos with ages ({MAX_REFERENCE_PHOTOS_TOTAL}{" "}
            reference photos maximum in total).
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_280px]">
            <div className="space-y-2 text-sm leading-6 text-muted-foreground">
              <p>1. Share a full photo or a clear face photo.</p>
              <p>2. Two photos are required: one younger and one current or recent.</p>
              <p>3. Optionally add more life-stage photos — each needs an age at the time of the photo.</p>
              <p>4. Avoid family or group photos. Cropped portraits focused only on the doctor are fine.</p>
              <p>These photos may also be used later to create a digital sketch reference.</p>
            </div>
            <img
              src="/reference-photo-sketch.png"
              alt="Photo guide sketch: Good — individual portrait or cropped face. Avoid — family or group photos."
              className="w-full rounded-sm border object-contain"
            />
          </div>

          <div className="grid gap-5 md:grid-cols-2">
            <div className="space-y-2">
              <Label htmlFor="field_young_photo_age">Age in Younger Photo *</Label>
              <Input
                id="field_young_photo_age"
                name="field_young_photo_age"
                {...invalidProps("field_young_photo_age")}
                type="number"
                min="1"
                required
                placeholder="25"
                value={formValues.young_photo_age}
                onChange={(event) => updateFieldValue("young_photo_age", event.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="young_photo">Younger Photo *</Label>
              {initialYoungPhotoPath ? (
                <p className="text-sm text-muted-foreground">
                  A younger photo is already attached. Upload a new file only if you want to
                  replace it.
                </p>
              ) : null}
              <Input
                id="young_photo"
                type="file"
                {...invalidProps("young_photo")}
                accept={PHOTO_ACCEPT}
                onChange={handleYoungPhotoChange}
              />
              {youngUploading ? (
                <p className="text-sm text-muted-foreground">Uploading photo…</p>
              ) : null}
              {youngUploadError ? (
                <p className="text-sm text-destructive">{youngUploadError}</p>
              ) : null}
              {youngPhotoPath && !youngUploading && !youngUploadError ? (
                <p className="text-sm text-muted-foreground">Photo saved.</p>
              ) : null}
              {youngPhotoPreviewUrl ? (
                <div className="flex items-center gap-3 rounded-sm border p-3">
                  <img
                    src={youngPhotoPreviewUrl}
                    alt="Preview of the uploaded younger photo"
                    className="h-16 w-16 rounded-sm border object-cover"
                  />
                  <p className="text-sm text-muted-foreground">Preview of the selected younger photo.</p>
                </div>
              ) : null}
            </div>
            <div className="space-y-2">
              <Label htmlFor="field_current_photo_age">Current Age in Recent Photo *</Label>
              <Input
                id="field_current_photo_age"
                name="field_current_photo_age"
                {...invalidProps("field_current_photo_age")}
                type="number"
                min="1"
                required
                placeholder="52"
                value={formValues.current_photo_age}
                onChange={(event) => updateFieldValue("current_photo_age", event.target.value)}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="current_photo">Current / Recent Photo *</Label>
              {initialCurrentPhotoPath ? (
                <p className="text-sm text-muted-foreground">
                  A current photo is already attached. Upload a new file only if you want to
                  replace it.
                </p>
              ) : null}
              <Input
                id="current_photo"
                type="file"
                {...invalidProps("current_photo")}
                accept={PHOTO_ACCEPT}
                onChange={handleCurrentPhotoChange}
              />
              {currentUploading ? (
                <p className="text-sm text-muted-foreground">Uploading photo…</p>
              ) : null}
              {currentUploadError ? (
                <p className="text-sm text-destructive">{currentUploadError}</p>
              ) : null}
              {currentPhotoPath && !currentUploading && !currentUploadError ? (
                <p className="text-sm text-muted-foreground">Photo saved.</p>
              ) : null}
              {currentPhotoPreviewUrl ? (
                <div className="flex items-center gap-3 rounded-sm border p-3">
                  <img
                    src={currentPhotoPreviewUrl}
                    alt="Preview of the uploaded current photo"
                    className="h-16 w-16 rounded-sm border object-cover"
                  />
                  <p className="text-sm text-muted-foreground">Preview of the selected current photo.</p>
                </div>
              ) : null}
            </div>
          </div>

          <div className="space-y-4 border-t pt-5">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:justify-between">
              <div>
                <p className="text-sm font-medium">Optional reference photos</p>
                <p className="text-sm text-muted-foreground">
                  Add up to {MAX_ADDITIONAL_REFERENCE_PHOTOS} more ({MAX_REFERENCE_PHOTOS_TOTAL}{" "}
                  photos total). You can select several at once; each needs the age in that photo.
                </p>
              </div>
              <MultiImagePickerButton
                label={extraReferenceSlots.length > 0 ? "Add more photos" : "Add photos"}
                className="shrink-0 gap-1.5"
                onFiles={addExtraReferencePhotos}
                disabled={
                  isSubmitting ||
                  extraReferenceSlots.length >= MAX_ADDITIONAL_REFERENCE_PHOTOS
                }
              />
            </div>

            {extraReferenceSlots.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No optional photos yet. Use &quot;Add photos&quot; to pick one or more, then enter the age for each.
              </p>
            ) : (
              <ul className="space-y-4">
                {extraReferenceSlots.map((slot, index) => (
                  <li
                    key={slot.id}
                    className="rounded-sm border border-border bg-muted/20 p-4 space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-medium">
                        Optional photo {index + 1}
                      </span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="h-9 w-9 shrink-0 text-muted-foreground hover:text-destructive"
                        onClick={() => removeExtraReferenceSlot(slot.id)}
                        disabled={isSubmitting}
                        aria-label="Remove optional photo"
                      >
                        <Trash2Icon className="size-4" />
                      </Button>
                    </div>
                    <div className="grid gap-4 sm:grid-cols-2">
                      <div className="space-y-2">
                        <Label htmlFor={`extra_ref_age_${slot.id}`}>Age in this photo *</Label>
                        <Input
                          id={`extra_ref_age_${slot.id}`}
                          type="number"
                          min="1"
                          placeholder="40"
                          value={slot.age}
                          onChange={(e) => updateExtraReferenceAge(slot.id, e.target.value)}
                          disabled={isSubmitting}
                        />
                      </div>
                      <div className="space-y-2">
                        <Label htmlFor={`extra_ref_file_${slot.id}`}>Photo *</Label>
                        {slot.uploading ? (
                          <p className="text-sm text-muted-foreground">Uploading photo…</p>
                        ) : null}
                        {slot.uploadError ? (
                          <p className="text-sm text-destructive">{slot.uploadError}</p>
                        ) : null}
                        {slot.path && !slot.uploading ? (
                          <p className="text-sm text-muted-foreground">
                            A photo is already saved for this slot. Choose a new file only to replace
                            it.
                          </p>
                        ) : null}
                        <Input
                          id={`extra_ref_file_${slot.id}`}
                          type="file"
                          accept={PHOTO_ACCEPT}
                          disabled={isSubmitting}
                          onChange={(e) =>
                            handleExtraReferenceFileChange(slot.id, e.target.files?.[0])
                          }
                        />
                        {slot.previewUrl ? (
                          <div className="flex items-center gap-3 rounded-sm border p-3">
                            <img
                              src={slot.previewUrl}
                              alt=""
                              className="h-16 w-16 rounded-sm border object-cover"
                            />
                            <p className="text-sm text-muted-foreground">Preview</p>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </CardContent>
      </Card>

      {photoLimitNotice ? (
        <Alert>
          <AlertCircleIcon />
          <AlertDescription>{photoLimitNotice}</AlertDescription>
        </Alert>
      ) : null}
      {autofillError ? (
        <Alert variant="destructive">
          <AlertCircleIcon />
          <AlertDescription>{autofillError}</AlertDescription>
        </Alert>
      ) : null}

      {/* Stays on screen while scrolling. On phones it sits just above the bottom nav. */}
      <div className="sticky bottom-[calc(var(--mobile-nav-height)+1px+env(safe-area-inset-bottom))] z-20 space-y-2 border bg-background/95 p-3 backdrop-blur md:bottom-0 md:p-4">
        {/* Errors live in the bar so they are always visible, not 7,000px down the page. */}
        {error ? (
          <Alert variant="destructive" aria-live="polite" className="py-2">
            <AlertCircleIcon />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <div className="flex flex-row-reverse gap-2 md:flex-row md:justify-end md:gap-3">
          <Button
            ref={draftButtonRef}
            type="submit"
            value="draft"
            disabled={isSubmitting}
            variant="outline"
            className="shrink-0"
          >
            {isSubmitting && submitIntent === "draft" ? "Saving..." : "Save draft"}
          </Button>
          <Button
            ref={finalButtonRef}
            type="submit"
            value="final"
            disabled={isSubmitting}
            className="min-w-0 flex-1 md:flex-none"
          >
            {isSubmitting && submitIntent === "final"
              ? "Submitting..."
              : isEditingDraft
                ? "Submit Final"
                : "Submit Request"}
          </Button>
        </div>
      </div>

      <MissingItemsDialog
        open={missingDialogItems.length > 0}
        items={missingDialogItems}
        onClose={() => setMissingDialogItems([])}
        onGoTo={(item) => {
          setMissingDialogItems([]);
          // After the popup has closed, so it doesn't take focus back.
          window.setTimeout(() => goToTarget(item.target), 0);
        }}
        secondaryAction={{
          label: "Save draft for now",
          onClick: () => {
            setMissingDialogItems([]);
            if (draftButtonRef.current) {
              formRef.current?.requestSubmit(draftButtonRef.current);
            }
          },
        }}
      />

      <RecommendedPhotosDialog
        open={photoWarningGaps.length > 0}
        gaps={photoWarningGaps}
        onClose={() => setPhotoWarningGaps([])}
        onAddPhotos={() => {
          const first = photoWarningGaps[0];
          setPhotoWarningGaps([]);
          if (first) {
            window.setTimeout(() => goToTarget(first.target), 0);
          }
        }}
        onSubmitAnyway={() => {
          setPhotoWarningGaps([]);
          skipPhotoWarningRef.current = true;
          capture("request_photo_warning_submit_anyway", {
            missing_photos: photoWarningGaps.map((gap) => gap.fieldKey),
          });
          if (finalButtonRef.current) {
            formRef.current?.requestSubmit(finalButtonRef.current);
          }
        }}
      />
    </form>
  );
}

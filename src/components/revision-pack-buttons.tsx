"use client";

import { useState } from "react";
import { CheckIcon, CopyIcon, DownloadIcon, LoaderCircleIcon } from "lucide-react";

import { Button } from "@/components/ui/button";

/** Admin-only: download one revision as a ZIP, or copy its JSON (with image links). */
export function RevisionPackButtons({
  requestId,
  commentId,
}: {
  requestId: string;
  commentId: string;
}) {
  const [copyState, setCopyState] = useState<"idle" | "loading" | "copied" | "error">("idle");
  const base = `/api/admin/requests/${requestId}/revision-pack/${commentId}`;

  async function copyJson() {
    setCopyState("loading");
    try {
      const response = await fetch(`${base}?format=json`, { cache: "no-store" });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      const json = await response.json();
      await navigator.clipboard.writeText(JSON.stringify(json, null, 2));
      setCopyState("copied");
      window.setTimeout(() => setCopyState("idle"), 2500);
    } catch {
      setCopyState("error");
      window.setTimeout(() => setCopyState("idle"), 3500);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2 pt-2">
      <Button asChild size="sm" variant="outline" className="gap-1.5">
        <a href={base} download>
          <DownloadIcon className="size-3.5" />
          Download revision pack (ZIP)
        </a>
      </Button>
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="gap-1.5"
        onClick={copyJson}
        disabled={copyState === "loading"}
      >
        {copyState === "loading" ? (
          <LoaderCircleIcon className="size-3.5 animate-spin" />
        ) : copyState === "copied" ? (
          <CheckIcon className="size-3.5" />
        ) : (
          <CopyIcon className="size-3.5" />
        )}
        {copyState === "copied"
          ? "JSON copied"
          : copyState === "error"
            ? "Couldn't copy, try again"
            : "Copy JSON"}
      </Button>
    </div>
  );
}

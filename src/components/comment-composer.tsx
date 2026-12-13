"use client";

import { useState } from "react";

import { SubmitButton } from "@/components/submit-button";
import { Textarea } from "@/components/ui/textarea";
import { addCommentAction } from "@/lib/actions";

/**
 * Box for posting a message to the request's comment thread.
 * The button stays disabled until something is typed, instead of the browser's
 * "Please fill out this field" popup.
 */
export function CommentComposer({ requestId }: { requestId: string }) {
  const [text, setText] = useState("");
  const isEmpty = text.trim().length === 0;

  return (
    <form
      action={async (formData) => {
        await addCommentAction(formData);
        setText("");
      }}
      className="space-y-2"
    >
      <input type="hidden" name="request_id" value={requestId} />
      <p className="text-sm font-medium">Message the team (optional)</p>
      <Textarea
        name="comment"
        rows={3}
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder="Write a message to the team…"
      />
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton type="submit" size="sm" disabled={isEmpty}>
          Post Message
        </SubmitButton>
        {isEmpty ? (
          <span className="text-xs text-muted-foreground">Type a message to post it.</span>
        ) : null}
      </div>
    </form>
  );
}

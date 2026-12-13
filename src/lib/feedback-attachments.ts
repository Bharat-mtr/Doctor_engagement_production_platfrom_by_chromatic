import { FeedbackAttachment } from "@/lib/storyboard";
import { createAdminClient } from "@/lib/supabase/admin";

export interface SignedFeedbackAttachment extends FeedbackAttachment {
  url: string | null;
}

const SIGNED_URL_SECONDS = 60 * 60 * 24;

function readAttachments(value: unknown): FeedbackAttachment[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter(
    (item): item is FeedbackAttachment =>
      Boolean(item) &&
      typeof item === "object" &&
      typeof (item as FeedbackAttachment).path === "string" &&
      typeof (item as FeedbackAttachment).caption === "string",
  );
}

/**
 * Adds viewable URLs for images attached to storyboard comments.
 * Comments loaded before the `attachments` column exists simply get no images.
 */
export async function withSignedCommentAttachments<T extends object>(
  comments: T[],
): Promise<(T & { attachments: SignedFeedbackAttachment[] })[]> {
  const perComment = comments.map((comment) =>
    readAttachments((comment as { attachments?: unknown }).attachments),
  );
  const paths = [...new Set(perComment.flat().map((attachment) => attachment.path))];

  const urlByPath = new Map<string, string>();
  if (paths.length > 0) {
    const { data } = await createAdminClient()
      .storage.from("request-assets")
      .createSignedUrls(paths, SIGNED_URL_SECONDS);
    for (const entry of data ?? []) {
      if (entry.path && entry.signedUrl) {
        urlByPath.set(entry.path, entry.signedUrl);
      }
    }
  }

  return comments.map((comment, index) => ({
    ...comment,
    attachments: perComment[index].map((attachment) => ({
      ...attachment,
      url: urlByPath.get(attachment.path) ?? null,
    })),
  }));
}

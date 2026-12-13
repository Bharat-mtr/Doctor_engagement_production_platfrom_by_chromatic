import { ReactNode } from "react";
import { CommentComposer } from "@/components/comment-composer";
import { RevisionPackButtons } from "@/components/revision-pack-buttons";
import { Separator } from "@/components/ui/separator";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { isRevisionComment } from "@/lib/revision-pack";
import { formatTimestamp, FeedbackAttachment } from "@/lib/storyboard";

interface CommentItem {
  id: string;
  comment: string;
  created_at: string;
  user_id: string;
  profiles?: {
    full_name: string | null;
    email: string | null;
  } | null;
  /** Images attached to storyboard feedback, with viewable URLs. */
  attachments?: (FeedbackAttachment & { url: string | null })[];
  /** Structured copy of a revision request (set on newer revision comments). */
  feedback?: unknown;
}

interface CommentThreadProps {
  requestId: string;
  comments: CommentItem[];
  canComment?: boolean;
  actions?: ReactNode;
  /** Admins: show "Download revision pack" / "Copy JSON" on revision comments. */
  showRevisionDownloads?: boolean;
}

function getInitials(name: string | null | undefined, email: string | null | undefined) {
  if (name) {
    return name
      .split(" ")
      .map((n) => n[0])
      .join("")
      .toUpperCase()
      .slice(0, 2);
  }
  return (email?.[0] ?? "U").toUpperCase();
}

export function CommentThread({
  requestId,
  comments,
  canComment = false,
  actions,
  showRevisionDownloads = false,
}: CommentThreadProps) {
  return (
    <section className="space-y-4">
      {comments.length === 0 ? (
        <p className="text-sm text-muted-foreground">No comments yet.</p>
      ) : (
        <div className="space-y-4">
          {comments.map((comment) => (
            <div key={comment.id} className="flex gap-3">
              <Avatar className="size-8">
                <AvatarFallback className="text-xs">
                  {getInitials(comment.profiles?.full_name, comment.profiles?.email)}
                </AvatarFallback>
              </Avatar>
              <div className="flex-1 space-y-1">
                <div className="flex items-center gap-2">
                  <p className="text-sm font-medium">
                    {comment.profiles?.full_name || comment.profiles?.email || "User"}
                  </p>
                  <span className="text-xs text-muted-foreground">
                    {new Date(comment.created_at).toLocaleString()}
                  </span>
                </div>
                <p className="whitespace-pre-wrap text-sm text-muted-foreground">{comment.comment}</p>
                {comment.attachments?.length ? (
                  <ul className="grid gap-2 pt-1 sm:grid-cols-2">
                    {comment.attachments.map((attachment, index) => (
                      <li
                        key={`${attachment.path}-${index}`}
                        className="flex gap-3 rounded-sm border bg-muted/20 p-2"
                      >
                        {attachment.url ? (
                          <a
                            href={attachment.url}
                            target="_blank"
                            rel="noreferrer"
                            className="block h-20 w-20 shrink-0 overflow-hidden rounded-sm border bg-muted"
                            title="Open full image"
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={attachment.url} alt={attachment.caption} className="h-full w-full object-cover" />
                          </a>
                        ) : (
                          <div className="h-20 w-20 shrink-0 rounded-sm border bg-muted" />
                        )}
                        <div className="min-w-0 space-y-0.5 text-xs">
                          <p className="font-medium text-muted-foreground">
                            {typeof attachment.timestamp === "number"
                              ? `At ${formatTimestamp(attachment.timestamp)}`
                              : "Overall photo"}
                          </p>
                          <p className="text-foreground">{attachment.caption}</p>
                          {attachment.usage ? (
                            <p className="text-muted-foreground">Use: {attachment.usage}</p>
                          ) : null}
                          {attachment.url ? (
                            <a
                              href={attachment.url}
                              target="_blank"
                              rel="noreferrer"
                              download
                              className="inline-block pt-0.5 text-primary underline-offset-2 hover:underline"
                            >
                              Open / download
                            </a>
                          ) : null}
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {showRevisionDownloads && isRevisionComment(comment) ? (
                  <RevisionPackButtons requestId={requestId} commentId={comment.id} />
                ) : null}
              </div>
            </div>
          ))}
        </div>
      )}

      {canComment ? (
        <>
          <Separator />
          <CommentComposer requestId={requestId} />
        </>
      ) : null}

      {actions ? (
        <>
          <Separator />
          {actions}
        </>
      ) : null}
    </section>
  );
}

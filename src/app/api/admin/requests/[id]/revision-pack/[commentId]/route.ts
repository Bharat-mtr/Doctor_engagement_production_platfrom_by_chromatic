import JSZip from "jszip";
import { NextResponse } from "next/server";

import { buildRevisionPack, isRevisionComment, RevisionCommentInput } from "@/lib/revision-pack";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import type { UserRole } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Admin-only export of one storyboard revision.
 * Default: ZIP with feedback.json, feedback.txt and named images.
 * `?format=json`: the same JSON as feedback.json (photo file names, no links).
 */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string; commentId: string }> },
) {
  const { id, commentId } = await params;
  const format = new URL(request.url).searchParams.get("format") === "json" ? "json" : "zip";

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .single<{ role: UserRole }>();
  if (profile?.role !== "admin") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const adminClient = createAdminClient();
  const { data: requestRow } = await adminClient
    .from("requests")
    .select("id,doctor_name")
    .eq("id", id)
    .maybeSingle<{ id: string; doctor_name: string }>();
  if (!requestRow) {
    return NextResponse.json({ error: "Request not found" }, { status: 404 });
  }

  const { data: comment } = await adminClient
    .from("storyboard_comments")
    .select("*,profiles(full_name,email)")
    .eq("id", commentId)
    .eq("request_id", id)
    .maybeSingle<
      RevisionCommentInput & { profiles: { full_name: string | null; email: string | null } | null }
    >();
  if (!comment || !isRevisionComment(comment)) {
    return NextResponse.json({ error: "Revision not found" }, { status: 404 });
  }

  const pack = buildRevisionPack({
    doctorName: requestRow.doctor_name,
    requestId: requestRow.id,
    requestedBy: comment.profiles?.full_name || comment.profiles?.email || "Unknown",
    comment,
  });

  if (format === "json") {
    // Same as feedback.json in the ZIP: photo file names only, no links.
    return NextResponse.json(pack.json, { headers: { "Cache-Control": "private, no-store" } });
  }

  const zip = new JSZip();
  const root = zip.folder(pack.folderName)!;
  root.file("feedback.json", `${JSON.stringify(pack.json, null, 2)}\n`);
  root.file("feedback.txt", pack.text);

  const missing: string[] = [];
  for (const image of pack.images) {
    const { data, error } = await adminClient.storage.from("request-assets").download(image.storagePath);
    if (error || !data) {
      missing.push(`${image.file} (${image.caption})`);
      continue;
    }
    root.file(image.file, await data.arrayBuffer());
  }
  if (missing.length > 0) {
    root.file(
      "missing-images.txt",
      `These images could not be added:\n${missing.map((line) => `- ${line}`).join("\n")}\n`,
    );
  }

  const zipBuffer = await zip.generateAsync({ type: "arraybuffer" });
  return new NextResponse(zipBuffer, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${pack.folderName}.zip"`,
      "Cache-Control": "private, no-store",
    },
  });
}

import JSZip from "jszip";
import { NextResponse } from "next/server";

import { safeFileSegment } from "@/lib/request-image-assets";
import { buildRequestPackageJson, getRequestPackageFiles } from "@/lib/request-package";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import type { JsonRecord, RequestRow, UserRole } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 60;

/**
 * Admin-only: the whole request in one ZIP — request.json (with file names in place of
 * storage paths) plus every uploaded photo, audio and document, named readably.
 */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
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

  const { data: request } = await supabase
    .from("requests")
    .select("id,doctor_name,status,form_data")
    .eq("id", id)
    .maybeSingle<Pick<RequestRow, "id" | "doctor_name" | "status" | "form_data">>();
  if (!request || request.status === "draft") {
    return NextResponse.json({ error: "Request not found" }, { status: 404 });
  }

  // Same data as the "Request JSON" panel on the admin request page.
  const requestJson: JsonRecord = { doctor_name: request.doctor_name, ...request.form_data };
  const files = getRequestPackageFiles(request.form_data);

  const rootFolder = `${safeFileSegment(request.doctor_name) || "request"}-${request.id.slice(0, 8)}`;
  const zip = new JSZip();
  const root = zip.folder(rootFolder)!;
  root.file("request.json", `${JSON.stringify(buildRequestPackageJson(requestJson, files), null, 2)}\n`);

  const adminClient = createAdminClient();
  const missing: string[] = [];
  for (const entry of files) {
    const { data, error } = await adminClient.storage.from("request-assets").download(entry.path);
    if (error || !data) {
      missing.push(`${entry.file} (${entry.label})`);
      continue;
    }
    root.file(entry.file, await data.arrayBuffer());
  }
  if (missing.length > 0) {
    root.file(
      "missing-files.txt",
      `These files could not be added:\n${missing.map((line) => `- ${line}`).join("\n")}\n`,
    );
  }

  const zipBuffer = await zip.generateAsync({ type: "arraybuffer" });
  return new NextResponse(zipBuffer, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${rootFolder}-request.zip"`,
      "Cache-Control": "private, no-store",
    },
  });
}

import { NextResponse } from "next/server";

import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { UserRole } from "@/lib/types";

export const runtime = "nodejs";
export const maxDuration = 60;

const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;

function safeFileName(fileName: string) {
  return fileName.toLowerCase().replace(/[^a-z0-9.\-_]/g, "-");
}

export async function POST(request: Request) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("role,company_id")
    .eq("id", user.id)
    .single<{ role: UserRole; company_id: string | null }>();

  if (!profile || profile.role !== "ops" || !profile.company_id) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const form = await request.formData();
  const file = form.get("file");
  const prefix = safeFileName(String(form.get("prefix") ?? ""));

  if (!prefix || prefix.includes("..")) {
    return NextResponse.json({ error: "Invalid upload." }, { status: 400 });
  }

  if (!file || typeof file === "string" || typeof file.arrayBuffer !== "function") {
    return NextResponse.json({ error: "A file is required." }, { status: 400 });
  }

  if (file.size <= 0) {
    return NextResponse.json({ error: "That file is empty." }, { status: 400 });
  }

  if (file.size > MAX_UPLOAD_BYTES) {
    return NextResponse.json({ error: "That file is too large to upload." }, { status: 413 });
  }

  const filename = safeFileName(file.name || "upload");
  const storagePath = `${profile.company_id}/${Date.now()}-${prefix}-${filename}`;
  const bytes = Buffer.from(await file.arrayBuffer());
  const adminClient = createAdminClient();
  const { error } = await adminClient.storage.from("request-assets").upload(storagePath, bytes, {
    contentType: file.type || "application/octet-stream",
    upsert: false,
  });

  if (error) {
    console.error("request-asset upload failed", error.message);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }

  return NextResponse.json({ path: storagePath });
}

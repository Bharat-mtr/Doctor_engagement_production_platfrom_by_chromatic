import { DashboardShell } from "@/components/dashboard-shell";
import { PostHogIdentify } from "@/components/posthog-identify";
import { requireRole } from "@/lib/auth";

export default async function AdminLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const profile = await requireRole("admin");
  return (
    <DashboardShell
      title="Admin Portal"
      subtitle={profile.full_name || profile.email}
      items={[
        { href: "/admin/dashboard", label: "Dashboard" },
        { href: "/admin/companies", label: "Companies" },
      ]}
    >
      <PostHogIdentify
        userId={profile.id}
        email={profile.email}
        name={profile.full_name}
        role={profile.role}
        companyId={profile.company_id}
      />
      {children}
    </DashboardShell>
  );
}

import { DashboardShell } from "@/components/dashboard-shell";
import { PostHogIdentify } from "@/components/posthog-identify";
import { requireRole } from "@/lib/auth";

export default async function SupervisorLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const profile = await requireRole("supervisor");
  return (
    <DashboardShell
      title="Supervisor Portal"
      subtitle={profile.full_name || profile.email}
      items={[
        { href: "/supervisor/dashboard", label: "Dashboard" },
        { href: "/supervisor/operators", label: "Operators" },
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

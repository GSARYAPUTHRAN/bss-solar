import { requireTicketManager } from "@/lib/auth";
import { isOfficeRole } from "@/lib/domain/role";
import { Page, PageHeader } from "@/components/layout";
import { ReportsNav } from "@/components/reports/reports-nav";

/**
 * Shell shared by every Reports page: the heading and the tabs between them.
 * The office gets every report; a supervisor only the Services report (their
 * one report, so no tabs) — the monthly report's own requireAdmin() turns
 * them away. Each page also calls its guard itself, because a layout is not
 * re-rendered on client navigation and must not be the only gate.
 */
export default async function ReportsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const profile = await requireTicketManager();

  if (!isOfficeRole(profile.role)) {
    return (
      <Page>
        <PageHeader
          title="Service report"
          description="Service visits by engineer, and complaints by plant brand."
        />
        {children}
      </Page>
    );
  }

  return (
    <Page>
      <PageHeader
        title="Reports"
        description="Monthly figures for the management team, and service work by engineer."
      />
      <ReportsNav />
      {children}
    </Page>
  );
}

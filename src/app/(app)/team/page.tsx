import Link from "next/link";
import { Plus } from "lucide-react";
import { requireAdmin } from "@/lib/auth";
import { profilesRepository } from "@/server/data";
import { parsePageParams } from "@/lib/pagination";
import { Page, PageHeader, FormError } from "@/components/layout";
import { TeamTable } from "@/components/team-table";
import { Button } from "@/components/ui/button";
import { canDeleteRole, deleteRolesLabel } from "@/lib/domain/role";
import type { TeamMember } from "@/lib/domain/team";

export const metadata = { title: "Team" };

export default async function TeamPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const me = await requireAdmin();
  const sp = await searchParams;
  const error = Array.isArray(sp.error) ? sp.error[0] : sp.error;

  const params = parsePageParams(sp, {
    filterKeys: ["role"],
    defaultSort: "full_name",
    defaultDir: "asc",
  });

  const [pageResult, directory] = await Promise.all([
    profilesRepository.page(params),
    profilesRepository.accounts(),
  ]);

  // Login e-mails live in Auth, not on the profile: join them on for the Edit
  // dialog, which prefills them and tells accounts with no sign-in yet.
  const emails = new Map(directory.accounts.map((a) => [a.id, a.email]));
  const members: TeamMember[] = pageResult.rows.map((profile) => ({
    ...profile,
    email: emails.get(profile.id) ?? null,
  }));

  return (
    <Page>
      <PageHeader
        title="Team"
        description="Staff accounts and the roles they work in."
      >
        <Button asChild>
          <Link href="/team/new">
            <Plus className="mr-2 h-4 w-4" /> Add Member
          </Link>
        </Button>
      </PageHeader>

      <FormError message={error} />
      <FormError
        message={
          directory.error
            ? "Members' sign-in e-mails could not be loaded, so editing them is unavailable right now. Reload to try again."
            : undefined
        }
      />

      <TeamTable
        profiles={members}
        viewer={{ id: me.id, role: me.role }}
        server={{
          total: pageResult.total,
          page: pageResult.page,
          pageSize: pageResult.pageSize,
        }}
      />
      <p className="text-xs text-muted-foreground">
        You cannot change your own roles to avoid accidental lock-out. Only the Super Admin
        can change an admin&apos;s role.
      </p>
      <p className="text-xs text-muted-foreground">
        <strong>Deleting</strong> team members, sales, projects and payments is
        for {deleteRolesLabel()} only, and cannot be undone.{" "}
        {canDeleteRole("admin") &&
          "Admins can delete coordinators, service engineers and supervisors; only the Super Admin can delete an admin. "}
        Nobody can delete the Super Admin, and nobody can delete their own
        account.
      </p>
      <details className="text-xs text-muted-foreground">
        <summary className="inline-flex min-h-11 cursor-pointer items-center font-medium underline underline-offset-4 md:min-h-0">
          How roles work
        </summary>
        <div className="space-y-1 pt-1">
          <p>
            <strong>Who sees what:</strong> admins see everything; coordinators the sales they
            log or share; service engineers the tickets assigned to them; supervisors every
            service ticket.
          </p>
          <p>
            <strong>Several roles:</strong> a member can hold Coordinator, Service
            Engineer and Supervisor together — say a coordinator who also services
            plants. They work in one role at a time and switch between them from the
            header (&ldquo;Working as …&rdquo;); the role they work in is marked in
            the list. Admin is held on its own.
          </p>
          <p>
            Use the pencil beside a name to correct a member&apos;s name, phone,
            e-mail or password — a member created with a placeholder e-mail has no
            sign-in until you set a real one. Admins can edit the name and phone of
            anyone except the Super Admin, and the e-mail and password of
            coordinators, service engineers, supervisors and themselves; another admin&apos;s
            sign-in and the Super Admin&apos;s details are the Super Admin&apos;s
            alone to change.
          </p>
          <p>
            <strong>Service Engineers</strong> sign in on their phones to work the
            service tickets assigned to them — they can start work and mark a ticket
            completed, but never see work orders, projects or payments while working
            as an engineer. A member who still holds open tickets keeps the Service
            Engineer or the Supervisor role until the tickets are reassigned, and
            cannot be deleted before that.
          </p>
          <p>
            <strong>Supervisors</strong> run the service desk: they see every
            service ticket, raise and assign tickets, change any status and read the
            services report — but never see work orders, projects or payments while
            working as a supervisor, and cannot delete a ticket. A ticket can be
            assigned to a supervisor too, like to an engineer. A member who owns or
            shares sales keeps the Coordinator role; adding Supervisor or Service
            Engineer to them is fine.
          </p>
          <p>
            There is exactly one <strong>Super Admin</strong> — the highest
            privilege. That role is <strong>not editable here by anyone</strong>: it
            is set directly on the database, so it cannot be granted, revoked or
            reassigned from the app.
          </p>
        </div>
      </details>
    </Page>
  );
}

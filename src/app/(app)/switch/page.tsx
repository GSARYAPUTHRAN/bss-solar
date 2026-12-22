import Link from "next/link";
import { Repeat } from "lucide-react";
import { requireProfile } from "@/lib/auth";
import { homeForRole } from "@/config/navigation";
import { Page, PageHeader, Section } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { SubmitButton } from "@/components/submit-button";
import { ROLE_LABELS, holdsRole, isUserRole } from "@/lib/domain/role";
import { safeReturnPath } from "@/lib/domain/role-switch";
import { switchRole } from "./actions";

export const metadata = { title: "Switch role" };

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Where a guard sends someone who holds the role a page needs but is working
 * in another (lib/auth.ts `requireRole`) — a notification or WhatsApp link to a
 * work order opened while out on a ticket, say. It only asks: the switch is the
 * button's POST (`switchRole`), never this page being opened, and afterwards
 * they land back on the page they wanted (`next`).
 */
export default async function SwitchRolePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const me = await requireProfile();
  const sp = await searchParams;
  const asked = first(sp.to) ?? "";
  const next = safeReturnPath(first(sp.next));
  const home = homeForRole(me.role);
  const working = ROLE_LABELS[me.role];

  const backHome = (
    <Button variant="outline" asChild className="h-11 md:h-9">
      <Link href={home}>Go to your home page</Link>
    </Button>
  );

  if (!isUserRole(asked) || !holdsRole(me.roles, asked)) {
    return (
      <Page size="tight">
        <PageHeader title="Switch role" />
        <Section>
          <div className="space-y-4">
            <p className="text-sm">
              {isUserRole(asked)
                ? `That page is for ${ROLE_LABELS[asked]}, a role you do not hold. Ask the office if you need it.`
                : "That link does not name a role you can switch to."}{" "}
              You are working as {working}.
            </p>
            {backHome}
          </div>
        </Section>
      </Page>
    );
  }

  const label = ROLE_LABELS[asked];

  if (asked === me.role) {
    return (
      <Page size="tight">
        <PageHeader title="Switch role" />
        <Section>
          <div className="space-y-4">
            <p className="text-sm">You are already working as {label}.</p>
            <Button asChild className="h-11 md:h-9">
              <Link href={next ?? home}>Continue</Link>
            </Button>
          </div>
        </Section>
      </Page>
    );
  }

  return (
    <Page size="tight">
      <PageHeader title={`Switch to ${label}?`} />
      <Section icon={Repeat} title={`This page is for ${label}`}>
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">
            You are working as {working} now. Switch to {label} to open it — your menu and
            home page change with the role, on every device you are signed in on. You can
            switch back any time from the header.
          </p>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button variant="outline" asChild className="h-11 md:h-9">
              <Link href={home}>Stay as {working}</Link>
            </Button>
            <form action={switchRole}>
              <input type="hidden" name="role" value={asked} />
              {next && <input type="hidden" name="next" value={next} />}
              <SubmitButton className="h-11 w-full md:h-9" loadingText="Switching…">
                Switch to {label}
              </SubmitButton>
            </form>
          </div>
        </div>
      </Section>
    </Page>
  );
}

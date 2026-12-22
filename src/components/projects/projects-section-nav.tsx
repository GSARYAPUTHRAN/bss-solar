import Link from "next/link";
import { SERVICE_PLANTS_PATH, SERVICE_PLANTS_TITLE } from "@/lib/domain/service-plant";
import { cn } from "@/lib/utils";

/** The Projects section's pages, in tab order. */
export const PROJECTS_SECTION_TABS = [
  { id: "projects", href: "/projects", label: "BSS projects" },
  { id: "plants", href: SERVICE_PLANTS_PATH, label: SERVICE_PLANTS_TITLE },
] as const;

export type ProjectsSectionTab = (typeof PROJECTS_SECTION_TABS)[number]["id"];

/**
 * The office's tab bar between its BSS projects and the plants it services but
 * did not install. Real links (each is its own route), so a `nav` with
 * `aria-current`, not an ARIA tablist. Supervisors reach the plants from their
 * own nav entry; coordinators never see them.
 */
export function ProjectsSectionNav({ current }: { current: ProjectsSectionTab }) {
  return (
    <nav aria-label="Projects section" className="max-w-full overflow-x-auto">
      <div className="inline-flex items-center gap-1 rounded-lg bg-muted p-1 text-muted-foreground">
        {PROJECTS_SECTION_TABS.map((tab) => {
          const active = tab.id === current;
          return (
            <Link
              key={tab.id}
              href={tab.href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "inline-flex h-11 md:h-10 items-center justify-center whitespace-nowrap rounded-md px-4 text-sm font-medium transition-colors",
                "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                active
                  ? "bg-background text-foreground shadow-sm dark:bg-input/30"
                  : "text-foreground/60 hover:text-foreground dark:text-muted-foreground dark:hover:text-foreground",
              )}
            >
              {tab.label}
            </Link>
          );
        })}
      </div>
    </nav>
  );
}

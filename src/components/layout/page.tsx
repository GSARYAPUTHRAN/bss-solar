import Link from "next/link";
import { ArrowLeft } from "lucide-react";
import { cn } from "@/lib/utils";
import { ReturnLink } from "./return-link";

const SIZES = {
  full: "max-w-7xl",
  wide: "max-w-5xl",
  narrow: "max-w-3xl",
  tight: "max-w-2xl",
} as const;

export type PageSize = keyof typeof SIZES;

/**
 * Page shell: centers content and applies a consistent max width + spacing.
 * Use as the outermost element of every route so layout stays uniform.
 */
export function Page({
  size = "full",
  className,
  children,
}: {
  size?: PageSize;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("mx-auto w-full space-y-6", SIZES[size], className)}>
      {children}
    </div>
  );
}

const BACK =
  "-my-2 inline-flex min-h-11 items-center gap-1 pr-3 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground md:my-0 md:min-h-0 md:pr-0";

/**
 * Standard page heading with optional back link and trailing actions.
 */
export function PageHeader({
  title,
  description,
  backHref,
  backToLastView,
  children,
}: {
  title: string;
  description?: string;
  backHref?: string;
  /**
   * Back goes to `backHref` as this person last left it in this tab — the
   * project tracker's board or list with its filters (ReturnLink) — rather
   * than to the plain page.
   */
  backToLastView?: { viewerId: string };
  children?: React.ReactNode;
}) {
  const back = (
    <>
      <ArrowLeft className="h-3.5 w-3.5" />
      Back
    </>
  );
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="space-y-1">
        {backHref &&
          (backToLastView ? (
            <ReturnLink section={backHref} viewerId={backToLastView.viewerId} className={BACK}>
              {back}
            </ReturnLink>
          ) : (
            <Link href={backHref} className={BACK}>
              {back}
            </Link>
          ))}
        <h1 className="text-2xl font-bold tracking-tight">{title}</h1>
        {description && (
          <p className="text-sm text-muted-foreground">{description}</p>
        )}
      </div>
      {children && (
        <div className="flex flex-wrap items-center gap-2">{children}</div>
      )}
    </div>
  );
}

import { IntentLink } from "@/components/intent-link";
import { Card, CardContent } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { LucideIcon } from "lucide-react";

/**
 * KPI tile for dashboards. `accent` controls the icon tint; pass `href` to make
 * the whole tile a link into the matching filtered list.
 */
export function StatCard({
  label,
  value,
  icon: Icon,
  accent = "bg-primary/10 text-primary",
  hint,
  href,
}: {
  label: string;
  value: string | number;
  icon: LucideIcon;
  accent?: string;
  hint?: string;
  href?: string;
}) {
  const card = (
    // min-w-0: in a grid, a long hint (two lines, then an ellipsis) must
    // not widen the tile, and so the page, past a phone's width.
    <Card className="h-full min-w-0 transition-shadow hover:shadow-md">
      <CardContent className="flex items-center justify-between gap-4 p-5">
        <div className="min-w-0">
          <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
            {label}
          </p>
          <p className="mt-1 text-2xl font-bold">{value}</p>
          {hint && (
            <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
              {hint}
            </p>
          )}
        </div>
        <div
          className={cn(
            "flex h-11 w-11 shrink-0 items-center justify-center rounded-lg",
            accent,
          )}
        >
          <Icon className="h-5 w-5" />
        </div>
      </CardContent>
    </Card>
  );

  if (!href) return card;

  return (
    <IntentLink
      href={href}
      className="block min-w-0 rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {card}
    </IntentLink>
  );
}

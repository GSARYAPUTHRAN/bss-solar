import type { ReactNode } from "react";
import { SearchX } from "lucide-react";
import { EmptyState } from "@/components/layout";
import { Button } from "@/components/ui/button";

/**
 * What a list shows when its filters or search match nothing — never the
 * first-time "nothing here yet" copy, which would read as if the data were
 * gone. One way out: clear what narrowed the list.
 *
 * `answer` is a list's own reply to a search (e.g. "raise a ticket for …");
 * the clear button then sits under it.
 */
export function NoMatches({
  search,
  filtered,
  onClear,
  answer,
}: {
  /** The search the rows were read with ("" when none). */
  search: string;
  /** Whether a filter (not only the search) narrowed the list. */
  filtered: boolean;
  onClear: () => void;
  answer?: ReactNode;
}) {
  const clear = (
    <Button
      type="button"
      variant={answer ? "outline" : "default"}
      className="h-10 md:h-8"
      onClick={onClear}
    >
      {filtered ? "Clear filters" : "Clear search"}
    </Button>
  );

  if (answer) {
    return (
      <div className="space-y-3">
        {answer}
        <div className="flex justify-center">{clear}</div>
      </div>
    );
  }

  return (
    <EmptyState
      icon={SearchX}
      title="No matches"
      description={
        search
          ? filtered
            ? "Nothing matches your search with these filters."
            : "Nothing matches your search."
          : "Nothing matches these filters."
      }
      action={clear}
    />
  );
}

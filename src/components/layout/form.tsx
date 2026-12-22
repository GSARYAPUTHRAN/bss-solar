import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

/**
 * A labelled form control. Wrap any input/select/textarea as children.
 */
export function FormField({
  label,
  htmlFor,
  required,
  hideLabel,
  hint,
  className,
  children,
}: {
  label: string;
  htmlFor?: string;
  required?: boolean;
  /** Keep the label for screen readers only (a heading above says the same). */
  hideLabel?: boolean;
  hint?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("space-y-2", className)}>
      <Label htmlFor={htmlFor} className={hideLabel ? "sr-only" : undefined}>
        {label}
        {required && <span className="ml-0.5 text-destructive">*</span>}
      </Label>
      {children}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/**
 * A titled part of a long form, ruled off from the part before it.
 */
export function FormSection({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-5 not-first:border-t not-first:pt-5">
      <h2 className="text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

/**
 * Responsive two-column grid for form fields.
 */
export function FormGrid({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("grid gap-5 sm:grid-cols-2", className)}>{children}</div>
  );
}

/**
 * Footer for form action buttons: right-aligned, and on a phone full-width with
 * the main button (the last one) first, where the thumb already is.
 */
export function FormActions({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex flex-col-reverse gap-2 border-t pt-4 sm:flex-row sm:justify-end">
      {children}
    </div>
  );
}

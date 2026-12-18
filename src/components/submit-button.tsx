"use client";

import { useFormStatus } from "react-dom";
import { Loader2 } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { useHoldDialog } from "@/components/ui/dialog";
import type { VariantProps } from "class-variance-authority";

type SubmitButtonProps = React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & {
    loadingText?: string;
  };

export function SubmitButton({
  children,
  loadingText,
  disabled,
  ...props
}: SubmitButtonProps) {
  const { pending } = useFormStatus();
  // In a dialog (a confirmation), the dialog stays open while this sends.
  useHoldDialog(pending);

  return (
    <Button type="submit" disabled={disabled || pending} {...props}>
      {pending ? (
        <>
          <Loader2 className="animate-spin" data-icon="inline-start" />
          {loadingText ?? children}
        </>
      ) : (
        children
      )}
    </Button>
  );
}

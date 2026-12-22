"use client";

import { useState, type ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/** A password box with a Show button: typing one blind on a phone goes wrong. */
export function PasswordInput({ className, ...props }: Omit<ComponentProps<typeof Input>, "type">) {
  const [shown, setShown] = useState(false);
  return (
    <div className="relative">
      <Input
        type={shown ? "text" : "password"}
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        className={cn("pr-16", className)}
        {...props}
      />
      <Button
        type="button"
        variant="ghost"
        className="absolute inset-y-0 right-0 h-full text-muted-foreground md:h-full"
        onClick={() => setShown((was) => !was)}
      >
        {shown ? "Hide" : "Show"} <span className="sr-only">password</span>
      </Button>
    </div>
  );
}

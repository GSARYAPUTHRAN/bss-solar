"use client";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export function FormSelect({
  name,
  options,
  defaultValue,
  value,
  onValueChange,
  placeholder,
  className,
  id,
  required,
  "aria-label": ariaLabel,
}: {
  name: string;
  options: { value: string; label: string }[];
  defaultValue?: string;
  /** Controlled: the chosen value, with `onValueChange`. */
  value?: string;
  onValueChange?: (value: string) => void;
  placeholder?: string;
  className?: string;
  /** Associates a <label htmlFor> with the trigger for click-to-focus. */
  id?: string;
  /** The browser refuses to submit the form until a value is chosen. */
  required?: boolean;
  "aria-label"?: string;
}) {
  return (
    <Select
      name={name}
      defaultValue={defaultValue}
      value={value}
      onValueChange={onValueChange}
      required={required}
    >
      <SelectTrigger id={id} aria-label={ariaLabel} className={className ?? "w-full"}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

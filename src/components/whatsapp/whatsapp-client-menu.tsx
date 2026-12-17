"use client";

import { useId } from "react";
import { ChevronDown, MessageCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { ClientUpdateLink } from "@/lib/domain/client-updates";
import { WhatsAppUnavailable } from "./whatsapp-buttons";

/**
 * "WhatsApp client" on the project page: the updates that fit the project now,
 * most relevant first, each a link that opens the customer's chat with the
 * message typed. Disabled with the reason when there is no number WhatsApp can
 * reach; nothing at all when there is nothing to send (a cancelled project).
 */
export function WhatsAppClientMenu({
  links,
  unavailable,
}: {
  links: readonly ClientUpdateLink[];
  unavailable: string | null;
}) {
  const reasonId = useId();
  if (unavailable) return <WhatsAppUnavailable reason={unavailable} id={reasonId} />;
  if (links.length === 0) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" className="h-10 md:h-8">
          <MessageCircle className="mr-2 h-4 w-4" aria-hidden />
          WhatsApp client
          <ChevronDown className="ml-1 h-4 w-4" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72">
        <DropdownMenuLabel>Send the client an update</DropdownMenuLabel>
        {links.map((link) => (
          <DropdownMenuItem key={link.key} asChild>
            <a
              href={link.href}
              target="_blank"
              rel="noopener noreferrer"
              className="min-h-10 cursor-pointer md:min-h-8"
            >
              {link.label}
            </a>
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <p className="px-1.5 py-1 text-xs text-muted-foreground">
          Opens WhatsApp with the message typed — check it, then press Send.
        </p>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

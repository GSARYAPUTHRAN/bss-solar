"use client";

import { useState } from "react";
import { Menu, LogOut, User as UserIcon } from "lucide-react";
import { BssLogo } from "@/components/bss-logo";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { ThemeToggle } from "@/components/theme-toggle";
import { NotificationBell } from "@/components/notifications/notification-bell";
import { forgetThisDevice } from "@/components/notifications/push-device";
import { SidebarNav } from "./sidebar-nav";
import { RoleSwitcher } from "./role-switcher";
import type { ModuleNav } from "@/config/navigation";
import { COMPANY } from "@/lib/constants";
import { ROLE_LABELS, isOfficeRole } from "@/lib/domain/role";
import type { Profile } from "@/lib/types";

function initials(name: string) {
  return name
    .split(" ")
    .map((n) => n[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
}

export function AppHeader({
  items,
  profile,
  signOutAction,
}: {
  items: ModuleNav[];
  profile: Profile;
  signOutAction: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);

  // Stop this phone receiving the outgoing user's pushes before the session
  // ends (the server-side removal needs it). Time-boxed: never blocks sign-out.
  async function handleSignOut() {
    await forgetThisDevice();
    await signOutAction();
  }

  return (
    // Tight on a phone: four 44px controls and a role name share 360px.
    <header className="sticky top-0 z-30 flex h-14 items-center gap-1 border-b bg-background/95 px-2 backdrop-blur sm:gap-3 sm:px-4">
      {/* Mobile menu */}
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            className="md:hidden"
            aria-label="Open menu"
          >
            <Menu className="h-5 w-5" />
          </Button>
        </SheetTrigger>
        <SheetContent side="left" className="w-64 p-0">
          <SheetHeader className="border-b">
            <SheetTitle className="flex items-center gap-2">
              <BssLogo variant="icon" className="h-8 w-8 shrink-0" />
              {COMPANY.name}
            </SheetTitle>
            <SheetDescription className="sr-only">
              Main navigation
            </SheetDescription>
          </SheetHeader>
          <div className="py-3">
            <SidebarNav items={items} onNavigate={() => setOpen(false)} />
          </div>
        </SheetContent>
      </Sheet>

      <div className="flex-1" />

      {/* Only for someone who holds more than one role. */}
      <RoleSwitcher role={profile.role} roles={profile.roles} />

      <ThemeToggle />

      <NotificationBell />

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" className="flex items-center gap-2 px-1.5 sm:px-2">
            <Avatar className="h-8 w-8">
              <AvatarFallback className="bg-primary/10 text-primary text-xs font-semibold">
                {initials(profile.full_name)}
              </AvatarFallback>
            </Avatar>
            <span className="hidden text-sm font-medium sm:inline">
              {profile.full_name}
            </span>
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuLabel className="flex flex-col gap-1">
            <span>{profile.full_name}</span>
            <Badge
              variant={isOfficeRole(profile.role) ? "default" : "secondary"}
              className="w-fit"
            >
              {ROLE_LABELS[profile.role]}
            </Badge>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="flex items-center gap-2 font-normal text-muted-foreground">
            <UserIcon className="h-4 w-4" />
            {profile.phone ?? "No phone on file"}
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <form action={handleSignOut}>
            <DropdownMenuItem
              asChild
              className="text-destructive focus:text-destructive"
            >
              <button type="submit" className="w-full cursor-pointer">
                <LogOut className="mr-2 h-4 w-4" />
                Sign out
              </button>
            </DropdownMenuItem>
          </form>
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  );
}

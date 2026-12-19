"use client";

import {
  BarChart3,
  ScrollText,
  LayoutDashboard,
  ClipboardList,
  KanbanSquare,
  SunMedium,
  Wrench,
  Users,
  UploadCloud,
  Wallet,
  type LucideIcon,
} from "lucide-react";
import type { NavIcon } from "@/config/navigation";

export const NAV_ICONS: Record<NavIcon, LucideIcon> = {
  dashboard: LayoutDashboard,
  reports: BarChart3,
  collections: Wallet,
  "work-orders": ClipboardList,
  projects: KanbanSquare,
  tickets: Wrench,
  plants: SunMedium,
  team: Users,
  onboarding: UploadCloud,
  audit: ScrollText,
};

"use client";

import { Suspense, type ReactNode } from "react";
import { Analytics } from "@vercel/analytics/react";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { NavigationProgress } from "@/components/navigation-progress";
import { FlashToast } from "@/components/flash-toast";
import { ThemeProvider } from "@/components/theme-provider";

export function Providers({ children }: { children: ReactNode }) {
  return (
    <ThemeProvider
      attribute="class"
      defaultTheme="system"
      enableSystem
      disableTransitionOnChange
    >
      {children}
      <NavigationProgress />
      {/* These read the address (useSearchParams): they wait for it on their own, not the page. */}
      <Suspense fallback={null}>
        <FlashToast />
        <Analytics />
        <SpeedInsights />
      </Suspense>
    </ThemeProvider>
  );
}

"use client";

import { ThemeProvider } from "next-themes";

import { PrefsProvider } from "@/lib/prefs";
import { LocaleProvider, type Locale } from "@/lib/i18n";
import { ProgressProvider } from "@/lib/progress";
import { ReviewProvider } from "@/lib/review";

export function Providers({ locale = "zh", children }: { locale?: Locale; children: React.ReactNode }) {
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem disableTransitionOnChange>
      <LocaleProvider locale={locale}>
        <ProgressProvider>
          <PrefsProvider>
            <ReviewProvider>{children}</ReviewProvider>
          </PrefsProvider>
        </ProgressProvider>
      </LocaleProvider>
    </ThemeProvider>
  );
}

import type { Metadata } from "next";
import { t } from "@/text/catalogue";
import "./globals.css";

// System fonts only: nothing is downloaded (design-system-mapping.md, Q6).
export const metadata: Metadata = {
  title: t("app.title"),
  description: t("app.skeleton-note"),
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="flex min-h-full flex-col">
        <header className="bg-background px-4 py-3 shadow-sm">
          <p className="mx-auto max-w-2xl text-lg font-semibold">{t("app.title")}</p>
          <p className="mx-auto max-w-2xl text-sm text-muted-foreground">
            {t("app.skeleton-note")}
          </p>
        </header>
        <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-4 px-4 py-6">
          {children}
        </main>
      </body>
    </html>
  );
}

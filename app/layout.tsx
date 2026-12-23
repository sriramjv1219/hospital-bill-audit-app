import type { Metadata } from "next";
import { t } from "@/text/catalogue";
import "./globals.css";

// System fonts only: nothing is downloaded (design-system-mapping.md, Q6).
export const metadata: Metadata = {
  title: t("app.title"),
  description: t("app.skeleton-note"),
};

/*
 * The root layout: the document, the stylesheet and the metadata only (internal-ui code-generation
 * Step 12; R-14). The family header and main column are in `app/(family)/layout.tsx`; the internal
 * tools have their own shell under `app/internal/`.
 */
export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="flex min-h-full flex-col">{children}</body>
    </html>
  );
}

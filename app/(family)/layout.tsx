import type { ReactNode } from "react";
import { headers } from "next/headers";
import { connection } from "next/server";
import { NonceProvider } from "@/components/security/NonceProvider";
import { NONCE_HEADER } from "@/contracts/shared/security/pagePolicy";
import { t } from "@/text/catalogue";
import { JourneyProvider } from "@/units/family-ui/journey/JourneyProvider";
import { FamilyFrame } from "@/units/family-ui/shell/FamilyFrame";

/*
 * The family layout, rendered per request (family-ui NFR7.3, NFR8.2, NFR11.1; security design
 * section 2; code-generation Step 18). It awaits `connection()` before it renders anything, outside
 * any `<Suspense>`, so no family page has a static shell and each is rendered with the proxy's
 * nonce; `instant = false` opts the segment out of instant-navigation validation. This supersedes
 * the Functional Design's "static shell" (NFR Requirements Q4 A, NFR Design Q2 A). It reads no
 * cookie, calls no unit and holds no data: the screens read through /api with `no-store`, and
 * `JourneyProvider` is the only holder of bill data, never inside `<Activity>`. The route group
 * `(family)` adds nothing to the address. No `loading.tsx` is placed under or above it.
 */
export const instant = false;

export default async function FamilyLayout({ children }: { readonly children: ReactNode }) {
  await connection();
  const nonce = (await headers()).get(NONCE_HEADER) ?? undefined;
  return (
    <>
      <NonceProvider nonce={nonce} />
      <JourneyProvider>
        <FamilyFrame note={t("app.skeleton-note")}>{children}</FamilyFrame>
      </JourneyProvider>
    </>
  );
}

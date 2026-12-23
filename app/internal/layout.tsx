import type { ReactNode } from "react";
import { headers } from "next/headers";
import { connection } from "next/server";
import { NonceProvider } from "@/units/internal-ui/shell/NonceProvider";
import { NONCE_HEADER } from "@/units/internal-ui/policy/buildInternalPolicy";

/*
 * The internal pages' layout (internal-ui NFR7.3, NFR8.1; security-design section 2; code-generation
 * Step 14). It awaits `connection()` before it renders anything, outside any `<Suspense>`, so the
 * internal pages have no static shell and every one is rendered per request with the proxy's nonce
 * (the NFR Design test showed that without it the pages are prebuilt with no nonce: never remove
 * it). `instant = false` opts the segment out of instant-navigation validation. It reads no session
 * and makes no access decision: each page runs its own guard (W1 step 2). It wraps pages only,
 * never the route handlers under `api/`.
 */
export const instant = false;

export default async function InternalLayout({ children }: { readonly children: ReactNode }) {
  await connection();
  const nonce = (await headers()).get(NONCE_HEADER) ?? undefined;
  return (
    <>
      <NonceProvider nonce={nonce} />
      {children}
    </>
  );
}

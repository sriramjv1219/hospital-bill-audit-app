"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { tabClient, type ApiClient } from "@/units/internal-ui/api/ApiClient";
import { SIGN_IN_PAGE } from "@/units/internal-ui/access/pageRoles";
import { t } from "@/text/catalogue";

/*
 * Sign out (internal-ui W2 step 4; code-generation Step 17): posts to `auth/sign-out`. On 204 the
 * browser follows the provider's end-session `Link` when there is one, else opens sign-in. Any other
 * answer also opens sign-in: the route clears the cookie whatever happens.
 */
export function endSessionAddress(link: string | null): string | undefined {
  if (!link) return undefined;
  const found = /<([^>]+)>\s*;\s*rel="?end-session"?/.exec(link)?.[1];
  if (!found) return undefined;
  try {
    const url = new URL(found);
    return url.protocol === "https:" || url.hostname === "127.0.0.1" || url.hostname === "localhost"
      ? url.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

export function SignOutButton({
  client = tabClient(),
  go = (address: string) => window.location.assign(address),
}: {
  readonly client?: ApiClient;
  readonly go?: (address: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const signOut = async () => {
    if (busy) return;
    setBusy(true);
    const answer = await client.call("POST /auth/sign-out");
    const next = answer.ok ? endSessionAddress(answer.headers.get("link")) : undefined;
    go(next ?? SIGN_IN_PAGE);
  };
  return (
    <Button variant="secondary" onClick={() => void signOut()} disabled={busy}>
      {busy ? t("internal.signing-out") : t("internal.sign-out")}
    </Button>
  );
}

"use client";
// The family link (BR2.3): `prefetch={false}` for `/upload` and later, which show bill data, and
// the default prefetch for `/` and `/consent`. Every family link is this component. While the tab
// is offline the move is held and the offline message shown instead (Step 46).
import Link from "next/link";
import type { ComponentProps } from "react";
import { mayPrefetch, type FamilyAddress } from "./familyGo";
import { holdMove } from "./offline";

/** The props of a family link: a family address and the anchor's own props. */
export type FamilyLinkProps = Omit<ComponentProps<typeof Link>, "href" | "prefetch"> & {
  readonly href: FamilyAddress;
};

/** A link to a family address, never prefetched when it shows bill data. */
export function FamilyLink({ href, onClick, ...rest }: FamilyLinkProps) {
  return (
    <Link
      href={href}
      prefetch={mayPrefetch(href) ? "auto" : false}
      onClick={(event) => {
        if (holdMove()) {
          event.preventDefault();
          return;
        }
        onClick?.(event);
      }}
      {...rest}
    />
  );
}

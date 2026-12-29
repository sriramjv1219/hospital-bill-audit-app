"use client";
// The family link (BR2.3): `prefetch={false}` for `/upload` and later, which show bill data, and
// the default prefetch for `/` and `/consent`. Every family link is this component.
import Link from "next/link";
import type { ComponentProps } from "react";
import { mayPrefetch, type FamilyAddress } from "./familyGo";

/** The props of a family link: a family address and the anchor's own props. */
export type FamilyLinkProps = Omit<ComponentProps<typeof Link>, "href" | "prefetch"> & {
  readonly href: FamilyAddress;
};

/** A link to a family address, never prefetched when it shows bill data. */
export function FamilyLink({ href, ...rest }: FamilyLinkProps) {
  return <Link href={href} prefetch={mayPrefetch(href) ? "auto" : false} {...rest} />;
}

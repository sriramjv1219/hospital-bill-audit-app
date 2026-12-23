import Link from "next/link";
import type { ReactNode } from "react";

/*
 * The internal pages' link (internal-ui BR1.6; NFR8.1; security-design section 6; code-generation
 * Step 17). `prefetch` is required, so every link chooses: a link to a page with test-set data passes
 * `false`, and Next.js never fetches that page before it is opened.
 */
/** A link standing alone in a list (navigation, Home): a 44 px tall target (NFR11.2, BR6.7). */
export const LIST_LINK =
  "inline-flex min-h-11 items-center text-primary underline underline-offset-4";

export function InternalLink({
  href,
  prefetch,
  children,
  className,
  current = false,
}: {
  readonly href: string;
  readonly prefetch: boolean;
  readonly children: ReactNode;
  readonly className?: string;
  readonly current?: boolean;
}) {
  if (!href.startsWith("/internal")) throw new Error("an internal link stays inside /internal");
  return (
    <Link
      href={href}
      prefetch={prefetch}
      className={className ?? "text-primary underline underline-offset-4"}
      {...(current ? { "aria-current": "page" as const } : {})}
    >
      {children}
    </Link>
  );
}

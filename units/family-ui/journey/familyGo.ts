// Every family address change goes through here (BR2.3; performance design section 8). Moves to an
// address that shows bill data are never prefetched. While the tab is offline every move is held
// and the provider shows the offline message instead (Step 46; NFR3.2; BR7.8).
import { holdMove } from "./offline";

/** The ten family addresses (Q9 A): no ID in any of them (NFR8.3). */
export const FAMILY_ADDRESSES = [
  "/",
  "/consent",
  "/upload",
  "/progress",
  "/confirm",
  "/report",
  "/report/lines",
  "/report/desk-summary",
  "/report/letters",
  "/finish",
] as const;
/** A family address. */
export type FamilyAddress = (typeof FAMILY_ADDRESSES)[number];

/** The addresses before any bill data exists: the only ones whose links may prefetch. */
const NO_BILL_DATA: ReadonlySet<string> = new Set(["/", "/consent"]);

/** True when a link to `href` may be prefetched: only `/` and `/consent` (BR2.3). */
export function mayPrefetch(href: FamilyAddress): boolean {
  return NO_BILL_DATA.has(href);
}

/** What a move needs from the router (`useRouter()` from `next/navigation`). */
export interface FamilyRouter {
  push(href: string): void;
  replace(href: string): void;
}

/**
 * Moves to a family address; `replace` for the guards that send a screen back (BR1.9). While the
 * tab is offline the move is held and nothing happens but the offline message (Step 46).
 */
export function familyGo(
  router: FamilyRouter,
  href: FamilyAddress,
  options: { readonly replace?: boolean } = {},
): void {
  if (holdMove()) return;
  if (options.replace) router.replace(href);
  else router.push(href);
}

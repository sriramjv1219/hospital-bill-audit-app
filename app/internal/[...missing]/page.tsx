import { notFound } from "next/navigation";

/*
 * Any internal address that is not a page (internal-ui D4 item 3; code-generation Step 20): it answers
 * the internal Not found page inside the internal layout, so the proxy's policy and `noindex`
 * headers apply, instead of the site's default 404. No data is read and no session is checked.
 */
export default function MissingInternalPage(): never {
  notFound();
}

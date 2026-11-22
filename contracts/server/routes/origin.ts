import "server-only";

/** The methods that change state and so need the Origin check (D-CD8). */
export const STATE_CHANGING_METHODS: ReadonlySet<string> = new Set([
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
]);

/**
 * True when a state-changing request's `Origin` header is exactly our own site's origin
 * (D-CD8, NFR7.8). A missing header, `null`, or any other origin is refused; there is no
 * fallback to `Referer`.
 */
export function isOwnOrigin(originHeader: string | null, siteOrigin: string): boolean {
  return originHeader !== null && originHeader === siteOrigin;
}

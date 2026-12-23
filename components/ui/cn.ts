/*
 * Joins class names, dropping empty ones (internal-ui code-generation Step 16): the local stand-in
 * for `clsx` and `tailwind-merge`, so the copied shadcn/ui parts add no package. It does not merge
 * conflicting Tailwind classes; a caller's class is added after the part's own.
 */
export function cn(...parts: readonly (string | false | null | undefined)[]): string {
  return parts.filter((p): p is string => typeof p === "string" && p.trim() !== "").join(" ");
}

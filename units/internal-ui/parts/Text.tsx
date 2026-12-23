import { t, type TextKey } from "@/text/catalogue";

/* One catalogue entry as text (internal-ui code-generation Step 17): screens never hold copy. */
export function Text({ k }: { readonly k: TextKey }) {
  return <>{t(k)}</>;
}

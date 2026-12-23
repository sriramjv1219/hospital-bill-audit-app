import { InternalShell } from "@/units/internal-ui/shell/InternalShell";
import { NotFoundView } from "@/units/internal-ui/shell/NotFoundView";

/*
 * "Not found" inside the internal layout (internal-ui W1; security-design section 2; code-generation
 * Step 14): a missing record inside a real page calls `notFound()`, which renders this per request
 * with the nonce. No navigation, no data.
 */
export default function InternalNotFound() {
  return (
    <InternalShell>
      <NotFoundView />
    </InternalShell>
  );
}

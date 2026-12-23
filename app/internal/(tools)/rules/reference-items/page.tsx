import { REFERENCE_LISTS } from "@/contracts/shared/library/vocabulary";
import { guardPage } from "@/units/internal-ui/access/guardPage";
import { ReferenceItemsPage } from "@/units/internal-ui/library/ReferenceItemsPage";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";

/*
 * `/internal/rules/reference-items` (internal-ui W6; code-generation Step 21): ops and domain admins.
 * `?list=` opens one of the known lists (the overdue page links here); anything else opens the first.
 */
const PATTERN = "/internal/rules/reference-items";

export default async function ReferenceItemsRoute({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { list } = await searchParams;
  const initialList =
    typeof list === "string" && (REFERENCE_LISTS as readonly string[]).includes(list)
      ? list
      : REFERENCE_LISTS[0];
  const decision = await guardPage(PATTERN);
  return (
    <GuardedPage decision={decision} currentPath={PATTERN}>
      {(staff) => (
        <ReferenceItemsPage roles={staff.roles} staffId={staff.staffId} initialList={initialList} />
      )}
    </GuardedPage>
  );
}

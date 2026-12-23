import { guardPage } from "@/units/internal-ui/access/guardPage";
import { pathOf } from "@/units/internal-ui/access/pageRoles";
import { RunPage } from "@/units/internal-ui/quality/RunPage";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";

/* `/internal/quality/runs/{runId}` (internal-ui W16 step 3; code-generation Step 42). */
const PATTERN = "/internal/quality/runs/{runId}";

export default async function RunRoute({
  params,
}: {
  readonly params: Promise<{ runId: string }>;
}) {
  const { runId } = await params;
  const decision = await guardPage(PATTERN, { runId });
  return (
    <GuardedPage decision={decision} currentPath="/internal/quality/runs">
      {() => <RunPage runId={runId} pagePath={pathOf(PATTERN, { runId })} />}
    </GuardedPage>
  );
}

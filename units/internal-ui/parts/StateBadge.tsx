import { Badge, type BadgeTone } from "@/components/ui/badge";
import { hasText, t } from "@/text/catalogue";

/*
 * A record's state as a labelled badge (internal-ui code-generation Step 17; WCAG 1.4.1): the
 * catalogue's text for `internal.state.<state>`, never colour alone. An unknown state shows its
 * own word, so nothing is hidden.
 */
const DANGER = new Set(["failed", "off", "withdrawn"]);
const POSITIVE = new Set(["live", "applied", "published", "in-set"]);

export function StateBadge({ state }: { readonly state: string }) {
  const key = `internal.state.${state}`;
  const tone: BadgeTone = DANGER.has(state)
    ? "danger"
    : POSITIVE.has(state)
      ? "positive"
      : "neutral";
  return (
    <Badge tone={tone} data-testid="state-badge" data-state={state}>
      {hasText(key) ? t(key) : state}
    </Badge>
  );
}

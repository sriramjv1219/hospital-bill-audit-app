// A finding's class (frontend-components section 3; BR10.7): the class text is always written,
// beside its icon, which is hidden from screen readers. Amber, blue and grey are the finding
// colours only; the primary teal is never used here.
import { AlertTriangle, CheckCircle2, HelpCircle } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { t } from "@/text/catalogue";

/** The class texts as `ReportContent` gives them. */
export type ClassText = "Likely error" | "Worth asking" | "Explained";

const STYLE: Readonly<
  Record<ClassText, { key: Parameters<typeof t>[0]; className: string; Icon: typeof AlertTriangle }>
> = {
  "Likely error": {
    key: "family.finding.class.likely-error",
    className: "border-likely-border bg-likely-tint text-likely",
    Icon: AlertTriangle,
  },
  "Worth asking": {
    key: "family.finding.class.worth-asking",
    className: "border-worth-border bg-worth-tint text-worth",
    Icon: HelpCircle,
  },
  Explained: {
    key: "family.finding.class.explained",
    className: "border-explained-border bg-explained-tint text-explained",
    Icon: CheckCircle2,
  },
};

/** The class label with its icon. */
export function ClassLabel({
  classText,
  testId,
}: {
  readonly classText: ClassText;
  readonly testId?: string;
}) {
  const { key, className, Icon } = STYLE[classText];
  return (
    <Badge className={`gap-1 ${className}`} data-testid={testId} data-class={classText}>
      <Icon aria-hidden="true" className="size-4" />
      <span>{t(key)}</span>
    </Badge>
  );
}

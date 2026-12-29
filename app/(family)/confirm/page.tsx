import { ConfirmScreen } from "@/units/family-ui/screens/confirm/ConfirmScreen";

/*
 * M5, confirm a few details (family-ui W14; code-generation Step 29). Rendered per request under
 * the family layout; the screen reads the case, the lines and the checklist through /api only.
 */
export default function ConfirmPage() {
  return <ConfirmScreen />;
}

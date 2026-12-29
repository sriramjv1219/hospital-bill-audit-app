import { ConsentScreen } from "@/units/family-ui/screens/consent/ConsentScreen";

/*
 * M2, consent and whose bill (family-ui W2, W3; code-generation Step 22). Rendered per request under
 * the family layout; the screen reads and writes through /api only and holds its answers until
 * they are sent.
 */
export default function ConsentPage() {
  return <ConsentScreen />;
}

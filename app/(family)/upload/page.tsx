import { UploadScreen } from "@/units/family-ui/screens/upload/UploadScreen";

/*
 * M3, add your documents (family-ui W4 to W11; code-generation Step 25). Rendered per request under
 * the family layout; the screen reads and writes through /api only, and the files go through the
 * tab's one upload engine in the journey store.
 */
export default function UploadPage() {
  return <UploadScreen />;
}

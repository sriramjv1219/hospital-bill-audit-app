import { ReportScreen } from "@/units/family-ui/screens/report/ReportScreen";

/*
 * M6, your report, with the M7 finding panel (family-ui W16 to W18; code-generation Steps 33 and
 * 34). Rendered per request under the family layout; the report is read through /api into the
 * journey store, the only holder of bill data, and the PDF is built on the device (ADR-007).
 */
export default function ReportPage() {
  return <ReportScreen />;
}

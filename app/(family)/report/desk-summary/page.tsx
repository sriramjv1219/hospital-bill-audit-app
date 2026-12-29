import { DeskSummaryPage } from "@/units/family-ui/screens/desk/DeskSummaryFull";

/*
 * M8, the Billing Desk Summary full screen, loaded directly or reloaded (family-ui W19; BR7.8;
 * code-generation Step 37). From `/report` the summary is switched in with `pushState` and this
 * page is not requested; here the report is learned through /api when the store holds none.
 */
export default function DeskSummaryRoute() {
  return <DeskSummaryPage />;
}

// The logger events, labels and count fields of change note CN-23 (findings-report plan Step 5).
import { LOG_EVENTS } from "@/contracts/server/log/events";
import {
  clearLogValueValidators,
  filterFields,
  registerLogValueValidator,
  VALIDATED_LABELS,
} from "@/contracts/server/log/logger";
import { registerFindingsReportLabels } from "@/units/findings-report/telemetry/labels";

const EVENTS = [
  "report-build-completed",
  "report-build-failed",
  "report-publish-refused",
  "report-content-served",
  "report-content-failed",
  "first-look-served",
  "letter-generated",
  "finding-withheld",
  "timeline-missing",
  "letter-wording-failed",
];

afterEach(() => clearLogValueValidators());

describe("findings-report log vocabulary (CN-23)", () => {
  it("has the ten events, named as the design writes them", () => {
    for (const event of EVENTS) expect(Object.hasOwn(LOG_EVENTS, event)).toBe(true);
  });

  it("keeps the four count fields and drops a fraction or a negative count", () => {
    expect(
      filterFields({ lineCount: 120, findingCount: 4, withheldCount: 1, revision: 3 }),
    ).toEqual({ lineCount: 120, findingCount: 4, withheldCount: 1, revision: 3 });
    expect(filterFields({ lineCount: 1.5, findingCount: -1, revision: "3" })).toEqual({});
  });

  it("keeps each label only inside its list once registered", () => {
    expect(VALIDATED_LABELS).toEqual(
      expect.arrayContaining(["fieldName", "templateId", "stepKey", "runPurpose", "letterType"]),
    );
    // Unregistered: always dropped.
    expect(filterFields({ stepKey: "billing-desk" })).toEqual({});
    registerFindingsReportLabels();
    expect(
      filterFields({
        fieldName: "reference",
        templateId: "letter-billing-query-list",
        stepKey: "billing-desk",
        runPurpose: "first-look",
        letterType: "grievance-escalation",
      }),
    ).toEqual({
      fieldName: "reference",
      templateId: "letter-billing-query-list",
      stepKey: "billing-desk",
      runPurpose: "first-look",
      letterType: "grievance-escalation",
    });
    expect(
      filterFields({
        fieldName: "patientName",
        templateId: "letter-unknown",
        stepKey: "insurer",
        runPurpose: "half",
        letterType: "query",
      }),
    ).toEqual({});
  });

  it("drops free text in any label, even a value its list might hold", () => {
    registerFindingsReportLabels();
    expect(filterFields({ fieldName: "Paracetamol 500 mg billed twice" })).toEqual({});
    expect(filterFields({ explanation: "text", description: "GLOVES" })).toEqual({});
  });

  it("never re-registers checkId: registering a label again replaces that unit's earlier check (CN-29)", () => {
    registerLogValueValidator("bill-analysis", "checkId", (v) => v === "chk_dup-01");
    registerFindingsReportLabels();
    // bill-analysis's check still holds, because findings-report does not touch checkId.
    expect(filterFields({ checkId: "chk_dup-01" })).toEqual({ checkId: "chk_dup-01" });
    // bill-analysis registering again replaces its own check: the earlier value is now dropped.
    registerLogValueValidator("bill-analysis", "checkId", (v) => v === "chk_rx-02");
    expect(filterFields({ checkId: "chk_dup-01" })).toEqual({});
  });
});

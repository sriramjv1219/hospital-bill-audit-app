// Step 10: the shape suite over every operation of every stand-in (BR1.1, BR1.2, BR1.5, BR10.1).
import type { BillReaderAdapter } from "@/contracts/types/interfaces/c6";
import {
  BILL_ANALYSIS,
  CASE_PROCESSING,
  DOCUMENT_INTAKE,
  FEEDBACK_INSIGHTS,
  FINDINGS_REPORT,
  SESSION_PRIVACY,
} from "../harness/operationTables";
import { shapeSuite, type OperationSpec } from "../harness/shapeSuite";
import { testContainer, type TestContainer } from "../harness/standIns";

let env: TestContainer;
beforeAll(async () => {
  env = await testContainer();
});
afterAll(() => env.cleanup());

function specs(target: () => object, table: Record<string, boolean>): readonly OperationSpec[] {
  return Object.entries(table).map(([name, notImplemented]) => ({
    name,
    notImplemented,
    call: (input: unknown) => {
      const unit = target() as Record<string, (arg: unknown) => Promise<unknown>>;
      return unit[name](input);
    },
  }));
}

function jobSpec(
  name: string,
  job: () => { run(): Promise<unknown> },
  notImplemented: boolean,
): OperationSpec {
  return { name, notImplemented, call: () => job().run() };
}

shapeSuite("session-privacy (C7)", () => [
  ...specs(() => env.c.sessionPrivacy, SESSION_PRIVACY),
  jobSpec("idleSweep.run", () => env.c.sessionPrivacy.idleSweep, false),
]);
shapeSuite("document-intake (C8)", () => specs(() => env.c.documentIntake, DOCUMENT_INTAKE));
shapeSuite("bill-analysis (C10)", () => specs(() => env.c.billAnalysis, BILL_ANALYSIS));
shapeSuite("case-processing (C9)", () => specs(() => env.c.caseProcessing, CASE_PROCESSING));
shapeSuite("findings-report (C11)", () => specs(() => env.c.findingsReport, FINDINGS_REPORT));
shapeSuite("feedback-insights (C12)", () => [
  ...specs(() => env.c.feedbackInsights, FEEDBACK_INSIGHTS),
  jobSpec("deletionJob.run", () => env.c.feedbackInsights.deletionJob, false),
]);
shapeSuite("recorded-output adapter (C3)", () =>
  specs(() => env.c.adapter as BillReaderAdapter, { readPage: false }),
);

describe("listSessionKeyedEntities", () => {
  it("is a plain list of names on every owner (C6), not a Result", () => {
    for (const owner of Object.values(env.c.owners)) {
      const list = owner.listSessionKeyedEntities();
      expect(Array.isArray(list)).toBe(true);
      expect(list.every((name) => typeof name === "string")).toBe(true);
    }
  });
});

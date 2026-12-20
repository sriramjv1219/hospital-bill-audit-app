// Step 42 (Bolt 26): the drift test of the contracts declarations' `checkClass` (functional-spec
// section 10, Q6 A; change note CN-46). Every declaration's class must equal bill-analysis's own
// class of that check, so the promotion gate's precision target (BR8.4) is never read from a stale
// copy. Synthetic data only: no bill is read.
import {
  CHECK_CLASSES,
  CHECK_DECLARATIONS,
  CheckDeclaration,
} from "@/contracts/server/declarations/checkDeclarations";
import { checkClassesOf } from "@/units/bill-analysis/accuracy/accuracyEntry";

describe("CheckDeclaration.checkClass matches bill-analysis's checkClasses (CN-46)", () => {
  const ours = new Map(CHECK_DECLARATIONS.map((d) => [d.checkId as string, d.checkClass]));
  const theirs = new Map(checkClassesOf().map((c) => [c.checkId as string, c.checkClass]));

  it("declares a class for exactly the checks bill-analysis defines", () => {
    expect([...ours.keys()].sort()).toEqual([...theirs.keys()].sort());
  });

  it("gives every declaration bill-analysis's class of that check", () => {
    for (const [checkId, checkClass] of theirs)
      expect([checkId, ours.get(checkId)]).toEqual([checkId, checkClass]);
  });

  it("uses only the three classes, and the strict shape refuses any other", () => {
    for (const d of CHECK_DECLARATIONS) expect(CHECK_CLASSES).toContain(d.checkClass);
    const one = CHECK_DECLARATIONS[0];
    expect(CheckDeclaration.safeParse({ ...one, checkClass: "explained" }).success).toBe(false);
    const { checkClass: _drop, ...noClass } = one;
    void _drop;
    expect(CheckDeclaration.safeParse(noClass).success).toBe(false);
  });
});

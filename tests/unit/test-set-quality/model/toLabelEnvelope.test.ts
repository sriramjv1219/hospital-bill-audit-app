// The stored label back in the label envelope's shape (internal-ui CN-IU2; NFR8.3 (3); code-generation
// Step 11): the reverse of fillLineIds, so the labelling and labels reads hand no lineId to the
// browser. Synthetic envelopes only.
import type { TestBillId } from "@/contracts/types/ids";
import { CHECK_DECLARATIONS } from "@/contracts/server/declarations/checkDeclarations";
import { LabelEnvelope } from "@/contracts/server/schemas/operations";
import { parseLabelledBill } from "@/units/bill-analysis";
import {
  fillLineIds,
  toLabelEnvelope,
  type FilledLabel,
} from "@/units/test-set-quality/model/labels";
import { envelopeFor, pagesOf } from "../fixtures/envelopes";

const BILL = "tbl_BBBBBBBBBBBBBBBBBBBBBB" as TestBillId;
const declaredChecks = new Set(CHECK_DECLARATIONS.map((d) => d.checkId));

function stored(envelope = envelopeFor(BILL), index = 0): FilledLabel {
  const answer = fillLineIds({
    testBillId: BILL,
    envelope: LabelEnvelope.parse(envelope),
    pages: pagesOf(index),
    declaredChecks,
    validate: parseLabelledBill,
  });
  if (!answer.ok) throw new Error(answer.error.reason);
  return answer.value;
}

/** Issue lines are stored by line ID order, so compare them as sets of positions. */
const byPosition = (e: ReturnType<typeof toLabelEnvelope>) => ({
  ...e,
  issueLabels: e.issueLabels.map((i) => ({
    ...i,
    lines: [...i.lines].sort((a, b) => a.page - b.page || a.line - b.line),
  })),
});

describe("toLabelEnvelope", () => {
  it("turns the stored label back into the envelope it came from", () => {
    const sent = LabelEnvelope.parse(envelopeFor(BILL));
    const back = toLabelEnvelope(stored());
    expect(LabelEnvelope.safeParse(back).success).toBe(true);
    expect(back.pageLines).toEqual(sent.pageLines);
    expect(byPosition(back).issueLabels).toEqual(byPosition(sent).issueLabels);
  });

  it("is a fixed point: filling the converted envelope gives the same stored label", () => {
    const first = stored();
    const again = stored(toLabelEnvelope(first) as never);
    expect(again).toEqual(first);
  });

  it("leaves no lineId anywhere and gives every bill line its position", () => {
    const back = toLabelEnvelope(stored());
    const text = JSON.stringify(back);
    expect(text).not.toMatch(/lin_|lineId/);
    const docs = back.labelledBill.billDocuments as { lines: { at?: unknown }[] }[];
    expect(docs.flatMap((d) => d.lines).every((l) => l.at !== undefined)).toBe(true);
  });

  it("does not change the stored label it reads", () => {
    const label = stored();
    const before = structuredClone(label);
    toLabelEnvelope(label);
    expect(label).toEqual(before);
  });

  it("throws on a line ID that is not in the page lines (a store fault, never answered)", () => {
    const label = stored();
    const broken: FilledLabel = {
      ...label,
      issueLabels: [
        {
          checkId: label.issueLabels[0]?.checkId ?? ("chk_x" as never),
          lineIds: ["lin_NOTALINEAAAAAAAAAAAAAA" as never],
        },
      ],
    };
    expect(() => toLabelEnvelope(broken)).toThrow(/not in its page lines/);
  });
});

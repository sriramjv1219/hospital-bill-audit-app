// family-ui code generation Step 35 (W15 step 2; BR2.6; NFR11.3; performance design section 3): the
// in-memory search index of the bill-lines screen. Synthetic lines only.
import {
  createLineIndexer,
  entryOf,
  LINE_FILTERS,
  matchLines,
  normaliseSearch,
} from "@/units/family-ui/lines/lineIndex";
import { billLine, manyLines } from "../../../fixtures/synthetic/family-ui/reports";

describe("normaliseSearch", () => {
  it("lower-cases, collapses runs of white space and trims", () => {
    expect(normaliseSearch("  OXYGEN \t  Charge\n ")).toBe("oxygen charge");
    expect(normaliseSearch("")).toBe("");
  });
});

describe("entryOf", () => {
  it("searches the text as read and the 'means' text, and sets both flags", () => {
    const entry = entryOf(
      billLine(1, {
        originalDescription: "RM  RENT",
        standardDescription: "Room rent",
        correctedByUser: true,
      }),
      new Set(),
    );
    expect(entry).toEqual({
      lineId: billLine(1).lineId,
      text: "rm rent room rent",
      changedByYou: true,
      needsALook: false,
    });
  });

  it("needs a look when the line is held or the answer's toConfirm list names it", () => {
    const line = billLine(2);
    expect(entryOf(line, new Set([line.lineId])).needsALook).toBe(true);
    expect(entryOf(billLine(3, { toConfirm: true }), new Set()).needsALook).toBe(true);
    expect(entryOf(billLine(4, { standardDescription: undefined }), new Set()).text).toBe(
      "syn item 4 (made up)",
    );
  });
});

describe("matchLines", () => {
  const lines = manyLines(200);
  const index = createLineIndexer().index(lines, []);

  it("matches every line with no search and the All filter", () => {
    expect(LINE_FILTERS).toEqual(["all", "changed", "needs-look"]);
    expect(matchLines(index, "", "all").size).toBe(200);
  });

  it("matches a search anywhere in the text, whatever its case and spacing", () => {
    const found = matchLines(index, "  oxygen   CHARGE ", "all");
    // OXYGEN lines are the 8th of every 50: 8, 58, 108, 158.
    expect([...found]).toEqual([8, 58, 108, 158].map((n) => billLine(n).lineId));
    expect(matchLines(index, "no such line", "all").size).toBe(0);
  });

  it("keeps only lines changed by you, or lines that need a look", () => {
    expect([...matchLines(index, "", "changed")]).toEqual([4, 104].map((n) => billLine(n).lineId));
    expect([...matchLines(index, "", "needs-look")]).toEqual(
      [6, 106].map((n) => billLine(n).lineId),
    );
    expect(matchLines(index, "oxygen", "changed").size).toBe(0);
  });
});

describe("createLineIndexer", () => {
  it("works out again only the entry of a line object that was replaced", () => {
    const indexer = createLineIndexer();
    const lines = manyLines(50);
    indexer.index(lines);
    expect(indexer.computed).toBe(50);
    indexer.index(lines);
    expect(indexer.computed).toBe(50);
    const after = lines.map((l, i) => (i === 9 ? { ...l, correctedByUser: true } : l));
    const index = indexer.index(after);
    expect(indexer.computed).toBe(51);
    expect(index[9]!.changedByYou).toBe(true);
  });

  it("works an entry out again when the line joins or leaves the toConfirm list", () => {
    const indexer = createLineIndexer();
    const lines = manyLines(3);
    indexer.index(lines, []);
    const index = indexer.index(lines, [lines[1]!.lineId]);
    expect(indexer.computed).toBe(4);
    expect(index[1]!.needsALook).toBe(true);
  });
});

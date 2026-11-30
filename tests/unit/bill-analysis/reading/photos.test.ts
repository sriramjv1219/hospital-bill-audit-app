// Step 13 (Bolt 3): photographed bills, scans and the discharge summary through readPage with
// their recordings (US3.10, US3.11; BR1.3). Synthetic pages only.
import { newId } from "@/contracts/server/ids/newId";
import { readPage } from "@/units/bill-analysis/reading/readPage";
import { answerKey } from "../helpers";
import { pageInput, testParts, type TestParts } from "../deps";
import { pageBytes } from "./pages";

let parts: TestParts;
beforeEach(async () => {
  parts = await testParts();
});

async function readAndStore(id: string, documentType: string) {
  const input = pageInput(parts, await pageBytes(id), { documentType });
  const result = await readPage(parts, input as never);
  const record = await parts.store.getPageReading(input.sessionId, input.pageId);
  if (!record.ok) throw new Error("not stored");
  return { result, record: record.value };
}

const asMap = (values: { field: string; text?: string }[]) =>
  Object.fromEntries(values.filter((v) => v.text !== undefined).map((v) => [v.field, v.text]));

describe("photos, scans and the discharge summary", () => {
  it.each([
    ["photo-final-bill-p1", "final-bill"],
    ["photo-pharmacy-bill", "pharmacy-bill"],
    ["photo-discharge-summary", "discharge-summary"],
    ["scan-interim-bill", "interim-bill"],
  ])("reads %s to its recording", async (id, documentType) => {
    const key = await answerKey(id);
    const { result, record } = await readAndStore(id, documentType);
    expect(result).toMatchObject({
      ok: true,
      value: { state: "read", lineCount: key.lines.length },
    });
    expect(record.lineRows.map((row) => asMap(row.cells))).toEqual(key.lines);
    expect(asMap(record.totals)).toEqual(key.totals);
    const unsealed = Object.fromEntries(
      Object.entries(key.header).filter(
        ([f]) =>
          !["patientName", "uhid", "phone", "address", "policyNumber", "patientAge"].includes(f),
      ),
    );
    expect(asMap(record.headerFields as { field: string; text?: string }[])).toEqual(unsealed);
  });

  it("keeps the discharge summary's diagnosis, procedure, dates and signature as values", async () => {
    for (const id of ["discharge-summary", "photo-discharge-summary"]) {
      const { record } = await readAndStore(id, "discharge-summary");
      expect(asMap(record.dischargeSummaryFields)).toEqual({
        admissionDate: "01/11/2026",
        dischargeDate: "04/11/2026",
        diagnosis: "Acute appendicitis (synthetic)",
        procedure: "Laparoscopic appendectomy",
        conditionAtDischarge: "Stable",
        signature: "Dr. A. Example (synthetic)",
      });
    }
  });

  it("marks a skewed low-quality photo below the legibility minimum unreadable", async () => {
    const { result, record } = await readAndStore("photo-low-quality", "final-bill");
    expect(result).toMatchObject({ ok: true, value: { state: "unreadable", lineCount: 0 } });
    expect(record.lineRows).toEqual([]);
    expect((await answerKey("photo-low-quality")).expectedState).toBe("unreadable");
  });

  it("reads a photo at the legibility minimum, and refuses it just under (BR1.3)", async () => {
    const at = await testParts();
    const atMin = { ...at, settings: { ...at.settings, pageLegibilityMin: 0.81 } };
    const input = pageInput(at, await pageBytes("photo-pharmacy-bill"), {
      sessionId: newId("SessionId"),
    });
    expect(await readPage(atMin, input as never)).toMatchObject({
      ok: true,
      value: { state: "read" },
    });
    const above = { ...at, settings: { ...at.settings, pageLegibilityMin: 0.811 } };
    expect(await readPage(above, { ...input, pageId: newId("PageId") } as never)).toMatchObject({
      ok: true,
      value: { state: "unreadable" },
    });
  });
});

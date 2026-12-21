// Change note CN-DI1 (document-intake code-generation Step 30): `buildBillModel` with
// document-intake's `documents` list. The listed types replace the ones recorded at reading,
// removed files give no lines, the pages of one document join one bill document (a bill number
// only merges documents, never splits one), near copies are looked for within a document, and the
// answer carries the duplicate page pairs and the summary-bill files. Synthetic bills only.
import type { DocumentId, FileId } from "@/contracts/types/ids";
import { newId } from "@/contracts/server/ids/newId";
import { FIXTURE_SNAPSHOT } from "@/units/bill-analysis/fixtures/snapshot";
import {
  currentReadings,
  summaryBillFileIdsOf,
} from "@/units/bill-analysis/builder/buildBillModel";
import { HOSPITAL_HEADER, Scenario, type V } from "./scenario";

const row = (description: string, net: V) => ({ description, net });

type Doc = {
  fileId: FileId;
  documentId: DocumentId;
  documentType: string;
  removed: boolean;
};
const listed = (
  fileId: FileId,
  documentId: DocumentId,
  documentType: string,
  removed = false,
): Doc => ({ fileId, documentId, documentType, removed });

/** Eight synthetic photos of one interim bill, stored with the type each had when read. */
async function eightPhotos(s: Scenario, firstHeader: Record<string, V> = {}) {
  const documentId = newId("DocumentId");
  const photos = [];
  for (let i = 0; i < 8; i += 1) {
    photos.push(
      await s.page({
        documentType: i === 0 ? "interim-bill" : "unclassified-bill",
        header: i === 0 ? { ...HOSPITAL_HEADER, ...firstHeader } : {},
        lines: [row(`Synthetic ward service ${i + 1}`, `${100 + i}.00`)],
      }),
    );
  }
  return { documentId, photos };
}

describe("buildBillModel with document-intake's documents (CN-DI1)", () => {
  it("builds one bill from eight photos of one document with no bill number (S2, BR11.1)", async () => {
    const s = await Scenario.create();
    const { documentId, photos } = await eightPhotos(s);
    const model = await s.builtWith(
      photos.map((p) => listed(p.fileId, documentId, "interim-bill") as never),
    );
    expect(model.billDocuments).toHaveLength(1);
    expect(model.billDocuments[0].documentType).toBe("interim-bill");
    expect(model.billDocuments[0].fileIds).toEqual(photos.map((p) => p.fileId));
    expect(model.billDocuments[0].documentKey).toBe(`interim-bill|doc:${documentId}`);
    expect(model.lines).toHaveLength(8);
  });

  it("keeps one bill when only the first photo prints the bill number (FD review R-03)", async () => {
    const s = await Scenario.create();
    const { documentId, photos } = await eightPhotos(s, { billNumber: "SYN-7001" });
    const model = await s.builtWith(
      photos.map((p) => listed(p.fileId, documentId, "interim-bill") as never),
    );
    expect(model.billDocuments).toHaveLength(1);
    expect(model.billDocuments[0].billNumber).toBe("SYN-7001");
    expect(model.billDocuments[0].fileIds).toHaveLength(8);
  });

  it("builds as before without the list: each unnumbered photo is its own bill", async () => {
    const s = await Scenario.create();
    await eightPhotos(s);
    const model = await s.built();
    expect(model.billDocuments.length).toBeGreaterThan(1);
  });

  it("uses a corrected type: a final bill becomes primary on the rebuild, no page is read (S21)", async () => {
    const s = await Scenario.create();
    const documentId = newId("DocumentId");
    const page = await s.page({
      documentType: "interim-bill",
      header: HOSPITAL_HEADER,
      lines: [row("Room charges, general ward", "2,500.00")],
    });
    const before = await s.builtWith([listed(page.fileId, documentId, "interim-bill") as never]);
    expect(before.billDocuments[0].documentType).toBe("interim-bill");
    const after = await s.builtWith([listed(page.fileId, documentId, "final-bill") as never]);
    expect(after.billDocuments).toHaveLength(1);
    expect(after.billDocuments[0].documentType).toBe("final-bill");
    expect(after.billDocuments[0].role).toBe("primary-hospital");
    // The case is kept across the rebuild (BR3.1).
    expect(after.case.caseId).toBe(before.case.caseId);
  });

  it("gives no lines for a removed file and keeps the others", async () => {
    const s = await Scenario.create();
    const keep = await s.page({
      documentType: "final-bill",
      header: HOSPITAL_HEADER,
      lines: [row("Consultation fee", "1,200.00")],
    });
    const gone = await s.page({
      documentType: "pharmacy-bill",
      lines: [row("Paracetamol 500 mg tablet", "20.00")],
    });
    const model = await s.builtWith([
      listed(keep.fileId, newId("DocumentId"), "final-bill") as never,
      listed(gone.fileId, newId("DocumentId"), "pharmacy-bill", true) as never,
    ]);
    expect(model.lines.map((l) => l.sourceFileId)).toEqual([keep.fileId]);
    expect(model.billDocuments.flatMap((d) => d.fileIds)).not.toContain(gone.fileId);
  });

  it("merges two documents of one type that print the same bill number, never two types", async () => {
    const s = await Scenario.create();
    const a = await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN 7002" },
      lines: [row("Room charges, general ward", "100.00")],
    });
    const b = await s.page({
      documentType: "final-bill",
      header: { billNumber: "syn-7002" },
      lines: [row("Consultation fee", "200.00")],
    });
    const c = await s.page({
      documentType: "pharmacy-bill",
      header: { billNumber: "SYN-7002" },
      lines: [row("Pantoprazole 40 mg tablet", "85.00")],
    });
    const docA = newId("DocumentId");
    const model = await s.builtWith([
      listed(a.fileId, docA, "final-bill") as never,
      listed(b.fileId, newId("DocumentId"), "final-bill") as never,
      listed(c.fileId, newId("DocumentId"), "pharmacy-bill") as never,
    ]);
    expect(model.billDocuments.map((d) => d.documentType)).toEqual(["final-bill", "pharmacy-bill"]);
    expect(model.billDocuments[0].fileIds).toEqual([a.fileId, b.fileId]);
    expect(model.billDocuments[0].documentKey).toBe(`final-bill|doc:${docA}`);
  });

  it("keeps two unnumbered documents of one type apart", async () => {
    const s = await Scenario.create();
    const a = await s.page({ documentType: "pharmacy-bill", lines: [row("Item A", "10.00")] });
    const b = await s.page({ documentType: "pharmacy-bill", lines: [row("Item B", "20.00")] });
    const model = await s.builtWith([
      listed(a.fileId, newId("DocumentId"), "pharmacy-bill") as never,
      listed(b.fileId, newId("DocumentId"), "pharmacy-bill") as never,
    ]);
    expect(model.billDocuments).toHaveLength(2);
  });

  it("builds nothing from a listed investigation report or not-a-hospital-document", async () => {
    const s = await Scenario.create();
    const a = await s.page({ documentType: "final-bill", lines: [row("Haemoglobin", "13.20")] });
    const b = await s.page({ documentType: "final-bill", lines: [row("Grocery", "99.00")] });
    const model = await s.builtWith([
      listed(a.fileId, newId("DocumentId"), "investigation-report") as never,
      listed(b.fileId, newId("DocumentId"), "not-a-hospital-document") as never,
    ]);
    expect(model.billDocuments).toEqual([]);
    expect(model.lines).toEqual([]);
  });

  it("keeps the recorded type of a read file that was not listed", async () => {
    const s = await Scenario.create();
    const page = await s.page({
      documentType: "final-bill",
      header: HOSPITAL_HEADER,
      lines: [row("Consultation fee", "1,200.00")],
    });
    const model = await s.builtWith([]);
    expect(model.billDocuments).toHaveLength(1);
    expect(model.billDocuments[0].documentKey).toBe(`final-bill|file:${page.fileId}`);
  });
});

describe("the new answer fields (CN-DI1)", () => {
  it("answers each copy page with the page kept, the page read first (S20)", async () => {
    const s = await Scenario.create();
    const spec = {
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-7003" },
      lines: [row("Room charges, general ward", "2,500.00")],
    };
    const first = await s.page(spec);
    const copy = await s.page(spec);
    const documentId = newId("DocumentId");
    const built = await s.build(undefined, FIXTURE_SNAPSHOT, [
      listed(first.fileId, documentId, "final-bill") as never,
      listed(copy.fileId, documentId, "final-bill") as never,
    ]);
    expect(built.ok && built.value.duplicatePages).toEqual([
      { copyPageId: copy.pageId, keptPageId: first.pageId },
    ]);
  });

  it("finds a near copy photographed twice within one unnumbered document", async () => {
    const s = await Scenario.create();
    const lines = Array.from({ length: 10 }, (_, i) =>
      row(`Synthetic service ${i}`, `${10 + i}.00`),
    );
    const blurred = [...lines];
    blurred[2] = row("Synthetlc service 2", "12.00");
    const a = await s.page({ documentType: "pharmacy-bill", lines });
    const b = await s.page({ documentType: "pharmacy-bill", lines: blurred });
    const withoutList = await s.build();
    expect(withoutList.ok && withoutList.value.duplicatePages).toEqual([]);
    const documentId = newId("DocumentId");
    const built = await s.build(undefined, FIXTURE_SNAPSHOT, [
      listed(a.fileId, documentId, "pharmacy-bill") as never,
      listed(b.fileId, documentId, "pharmacy-bill") as never,
    ]);
    expect(built.ok && built.value.duplicatePages).toEqual([
      { copyPageId: b.pageId, keptPageId: a.pageId },
    ]);
  });

  it("answers the files of summary-only bills, and none otherwise", async () => {
    const s = await Scenario.create();
    const summary = await s.page({
      documentType: "summary-bill",
      header: HOSPITAL_HEADER,
      lines: [row("Pharmacy", "5,000.00")],
    });
    const itemised = await s.page({
      documentType: "final-bill",
      lines: [row("Consultation fee", "1,200.00")],
    });
    const built = await s.build(undefined, FIXTURE_SNAPSHOT, [
      listed(summary.fileId, newId("DocumentId"), "summary-bill") as never,
      listed(itemised.fileId, newId("DocumentId"), "final-bill") as never,
    ]);
    expect(built.ok && built.value.summaryBillFileIds).toEqual([summary.fileId]);
    const plain = await s.build();
    expect(plain.ok && plain.value.summaryBillFileIds).toEqual([summary.fileId]);
  });

  it("answers empty lists for a session with no readings", async () => {
    const s = await Scenario.create();
    const built = await s.build(undefined, FIXTURE_SNAPSHOT, []);
    expect(built.ok && [built.value.duplicatePages, built.value.summaryBillFileIds]).toEqual([
      [],
      [],
    ]);
  });
});

describe("the pure helpers (CN-DI1)", () => {
  it("leaves the readings as recorded without a list", () => {
    const record = { fileId: newId("FileId"), documentType: "final-bill" } as never;
    expect(currentReadings([record], undefined)).toEqual({ readings: [record] });
  });

  it("drops removed files, retypes listed ones and maps each file's document", () => {
    const keep = newId("FileId");
    const gone = newId("FileId");
    const doc = newId("DocumentId");
    const out = currentReadings(
      [
        { fileId: keep, documentType: "unclassified-bill" } as never,
        { fileId: gone, documentType: "final-bill" } as never,
      ],
      [
        listed(keep, doc, "estimate") as never,
        listed(gone, newId("DocumentId"), "x", true) as never,
      ],
    );
    expect(out.readings).toEqual([{ fileId: keep, documentType: "estimate" }]);
    expect([...(out.documentOf ?? new Map()).entries()]).toEqual([[keep, doc]]);
  });

  it("lists each summary-bill file once", () => {
    const f = newId("FileId");
    expect(
      summaryBillFileIdsOf({
        billDocuments: [
          { isSummaryBill: true, fileIds: [f] },
          { isSummaryBill: true, fileIds: [f] },
          { isSummaryBill: false, fileIds: [newId("FileId")] },
        ] as never,
      }),
    ).toEqual([f]);
  });
});

// Step 20: W2 step 7 - catalogue matching and line details (BR4.3 to BR4.10; Q2 A). The catalogue
// is the fixture snapshot's, with every entry invented.
import type { RuleSnapshot } from "@/contracts/types/shapes";
import { FIXTURE_SNAPSHOT } from "@/units/bill-analysis/fixtures/snapshot";
import {
  feeTypeOf,
  implantDetailsOf,
  indexCatalogue,
  matchLine,
  printedPackSize,
  roomCategoryOf,
} from "@/units/bill-analysis/builder/matching";
import {
  readSnapshotContent,
  type CatalogueContent,
} from "@/units/bill-analysis/model/snapshotContent";
import { HOSPITAL_HEADER, lineNamed, Scenario } from "./scenario";

function fixtureCatalogue(): CatalogueContent {
  const content = readSnapshotContent(FIXTURE_SNAPSHOT);
  if (!content.ok) throw new Error("fixture unreadable");
  return content.value.catalogue;
}

const HOSPITAL = HOSPITAL_HEADER.hospitalName;

describe("matching in the fixed order (BR4.3 to BR4.6)", () => {
  const index = indexCatalogue(fixtureCatalogue());

  it("matches the hospital's item code first, for that hospital only", () => {
    const byCode = matchLine(index, {
      description: "anything at all",
      hospitalCode: "rm001",
      hospital: HOSPITAL,
    });
    expect([byCode.entry?.entryId, byCode.matchStatus, byCode.category]).toEqual([
      "room-general-ward",
      "code",
      "Room & Boarding",
    ]);
    const elsewhere = matchLine(index, {
      description: "anything at all",
      hospitalCode: "RM001",
      hospital: "Another Hospital (synthetic)",
    });
    expect(elsewhere.matchStatus).toBe("unmatched");
  });

  it("then the normalised name or a known spelling, with abbreviations expanded (BR4.4)", () => {
    expect(matchLine(index, { description: "PARACETAMOL 500 MG TABLET" }).matchStatus).toBe("name");
    const alias = matchLine(index, { description: "PCM 500 tab." });
    expect([alias.entry?.entryId, alias.matchStatus]).toEqual(["drug-paracetamol-500-tab", "name"]);
    expect(matchLine(index, { description: "Inj. Ceftriaxone 1 g" }).matchStatus).not.toBe("name");
    expect(matchLine(index, { description: "Ceftriaxone 1 g inj" }).entry?.entryId).toBe(
      "drug-ceftriaxone-1g-inj",
    );
  });

  it("then keyword rules or the section heading when they give exactly one category", () => {
    const keyword = matchLine(index, { description: "Chest x-ray PA view" });
    expect([keyword.entry, keyword.matchStatus, keyword.category]).toEqual([
      undefined,
      "keyword",
      "Radiology & Imaging",
    ]);
    const bySection = matchLine(index, { description: "Item 42", section: "Investigations" });
    expect([bySection.matchStatus, bySection.category]).toEqual(["keyword", "Laboratory"]);
    const two = matchLine(index, { description: "Room nursing charges" });
    expect([two.matchStatus, two.category]).toEqual(["unmatched", "Other"]);
  });

  it("else leaves the line in Other with no entry", () => {
    expect(matchLine(index, { description: "Miscellaneous item" })).toEqual({
      matchStatus: "unmatched",
      category: "Other",
    });
  });

  it("chooses no entry on a tie; the shared category only when every candidate shares it (BR4.5)", () => {
    const base = fixtureCatalogue();
    const tie = (category: "Laboratory" | "Radiology & Imaging") =>
      indexCatalogue({
        ...base,
        entries: [
          {
            entryId: "a",
            name: "Panel test",
            aliases: [],
            hospitalCodes: [{ hospital: HOSPITAL, code: "X1" }],
            category: "Laboratory",
            kind: "investigation",
          },
          {
            entryId: "b",
            name: "Panel test",
            aliases: [],
            hospitalCodes: [{ hospital: HOSPITAL, code: "X1" }],
            category,
            kind: "investigation",
          },
        ],
      });
    expect(matchLine(tie("Laboratory"), { description: "Panel test" })).toEqual({
      matchStatus: "unmatched",
      category: "Laboratory",
    });
    expect(matchLine(tie("Radiology & Imaging"), { description: "Panel test" })).toEqual({
      matchStatus: "unmatched",
      category: "Other",
    });
    expect(
      matchLine(tie("Laboratory"), { description: "x", hospitalCode: "X1", hospital: HOSPITAL }),
    ).toEqual({ matchStatus: "unmatched", category: "Laboratory" });
    // The order of the entries never decides a tie.
    const reversed = indexCatalogue({ ...base, entries: [...base.entries].reverse() });
    for (const description of ["PCM 500 tab", "Chest x-ray", "Surgeon fee", "Nothing known"]) {
      expect(matchLine(reversed, { description })).toEqual(matchLine(index, { description }));
    }
  });
});

describe("line details (BR4.7 to BR4.10)", () => {
  it("copies a drug's identity and lets a printed pack size override it (BR4.7)", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "pharmacy-bill",
      header: { hospitalName: HOSPITAL },
      lines: [
        { code: "PH101", description: "Paracetamol 500 mg tablet", net: "20.00" },
        { code: "PH101", description: "Paracetamol 500 mg tablet strip of 15", net: "30.00" },
      ],
    });
    const model = await s.built();
    expect(lineNamed(model, "Paracetamol 500 mg tablet").drugIdentity).toEqual({
      genericName: "paracetamol",
      strength: "500 mg",
      dosageForm: "tablet",
      packSize: 10,
      ceilingKey: "nppa-paracetamol-500-tab",
    });
    expect(lineNamed(model, "Paracetamol 500 mg tablet strip of 15").drugIdentity?.packSize).toBe(
      15,
    );
    expect(printedPackSize("Tab X 10's")).toBe(10);
    expect(printedPackSize("Tab X 10 tabs/strip")).toBe(10);
    expect(printedPackSize("Tab X")).toBeUndefined();
  });

  it("maps consumables to IRDAI List II, III or IV with their tag, never List I (BR4.8)", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-8001" },
      lines: [
        { description: "Attendant kit", net: "100.00" },
        { description: "IV cannula 20G", net: "150.00" },
        { description: "Nebuliser kit", net: "200.00" },
        { description: "Disposable gloves", net: "50.00" },
      ],
    });
    const model = await s.built();
    expect(model.lines.map((l) => [l.irdaiList, l.inclusionTag])).toEqual([
      ["II", "room"],
      ["III", "procedure"],
      ["IV", "treatment"],
      [undefined, undefined],
    ]);
    expect(JSON.stringify(model.lines)).not.toMatch(/"irdaiList":"I"/);
  });

  it("gives an implant only the make, model and batch printed on it or on its sticker (BR4.9)", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "implant-sticker",
      header: { make: "Synthetic Devices", model: "SD-STENT-1", batch: "LOT-77" },
    });
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-8002" },
      lines: [{ description: "Drug eluting coronary stent", net: "30,000.00" }],
    });
    const model = await s.built();
    expect(lineNamed(model, "Drug eluting coronary stent").implantDetails).toEqual({
      deviceKind: "coronary-stent",
      make: "Synthetic Devices",
      model: "SD-STENT-1",
      batch: "LOT-77",
      capKey: "nppa-des",
    });
    expect(model.implantEvidence).toHaveLength(1);
    const noEvidence = implantDetailsOf(undefined, "Implants & Devices", {}, [], 1);
    expect(noEvidence).toEqual({});
    expect(implantDetailsOf(undefined, "Laboratory", { make: "X" }, [], 1)).toBeUndefined();
  });

  it("reads make, model and batch from a line's own words before any evidence", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-8003" },
      lines: [
        { description: "Total knee implant make Synthortho model SK-2 lot B19", net: "50,000.00" },
      ],
    });
    const model = await s.built();
    expect(model.lines[0].implantDetails).toMatchObject({
      make: "Synthortho",
      model: "SK-2",
      batch: "B19",
    });
  });

  it("gives a fee line its type and the doctor's name as printed (BR4.10)", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-8004" },
      lines: [
        { description: "Surgeon fee - Dr. A. Example", net: "15,000.00" },
        { description: "Assistant surgeon charges", net: "5,000.00", doctor: "Dr B Sample" },
        { description: "Anaesthetist fee", net: "6,000.00" },
        { description: "Consultation fee", net: "1,200.00", code: "CN001" },
      ],
    });
    const model = await s.built();
    expect(model.lines.map((l) => [l.feeType, l.doctor])).toEqual([
      ["surgeon", "Dr. A. Example"],
      ["assistant-surgeon", "Dr B Sample"],
      ["anaesthetist", undefined],
      ["consultant-visit", undefined],
    ]);
    expect(feeTypeOf(undefined, "Professional Fees", "Dietician referral by specialist")).toBe(
      "specialist-referral",
    );
    expect(feeTypeOf(undefined, "Professional Fees", "Something else")).toBe("other-fee");
    expect(feeTypeOf(undefined, "OT & Procedure", "Operation theatre charges")).toBeUndefined();
    expect(feeTypeOf(undefined, "Laboratory", "CBC")).toBeUndefined();
  });

  it("names a room line's category from its words or its section (RM-02)", () => {
    expect(roomCategoryOf("Room & Boarding", "Room charges, general ward", undefined)).toBe(
      "general ward",
    );
    expect(roomCategoryOf("Room & Boarding", "Bed charges", "Semi-private rooms")).toBe(
      "semi private",
    );
    expect(roomCategoryOf("ICU/HDU", "ICU bed charges", undefined)).toBe("icu");
    expect(roomCategoryOf("Laboratory", "general ward", undefined)).toBeUndefined();
  });

  it("matches every line of the synthetic final bill to its entry, every run the same (US3.12)", async () => {
    const runs: string[] = [];
    for (let i = 0; i < 2; i += 1) {
      const s = await Scenario.create();
      await s.readFixture("final-bill-p1", "final-bill");
      await s.readFixture("final-bill-p2", "final-bill");
      const model = await s.built();
      expect(model.lines.every((l) => l.matchStatus !== "unmatched")).toBe(true);
      runs.push(
        JSON.stringify(model.lines.map((l) => [l.catalogueEntryId, l.category, l.matchStatus])),
      );
    }
    expect(runs[0]).toBe(runs[1]);
  });

  it("raises an unmatched-line issue for each unmatched line of a checked bill (BR4.6)", async () => {
    const s = await Scenario.create();
    await s.page({
      documentType: "final-bill",
      header: { ...HOSPITAL_HEADER, billNumber: "SYN-8005" },
      lines: [
        { description: "Mystery service", net: "10.00" },
        { description: "Surgeon fee", net: "10.00" },
      ],
    });
    const model = await s.built();
    const issues = model.consistencyIssues.filter((i) => i.kind === "unmatched-line");
    expect(issues).toHaveLength(1);
    expect(issues[0].lineIds).toEqual([lineNamed(model, "Mystery service").lineId]);
    expect(issues[0].fields).toEqual(["category"]);
  });

  it("matches nothing when the snapshot publishes no catalogue, so every line is Other", async () => {
    const s = await Scenario.create();
    await s.readFixture("final-bill-p1", "final-bill");
    const empty = {
      ...FIXTURE_SNAPSHOT,
      catalogue: {},
      ruleLibraryVersion: "empty-1",
    } as RuleSnapshot;
    const model = await s.built(undefined, empty);
    expect(model.lines.every((l) => l.category === "Other" && l.matchStatus === "unmatched")).toBe(
      true,
    );
  });
});

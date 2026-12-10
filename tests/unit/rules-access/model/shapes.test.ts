// Step 4 (data model layer): every shape refuses unknown fields at every level, the label shape,
// and the checks of one edit's value (BR1.1 to BR1.8, BR4.1, BR4.9). Synthetic data only.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { newId } from "@/contracts/server/ids/newId";
import { validateEdit } from "@/units/rules-access/model/editValidation";
import {
  ItemEdit,
  LibraryLabel,
  LibraryVersion,
  Provenance,
  RuleChange,
  StoredRevision,
} from "@/units/rules-access/model/library";
import { splitReferenceKey } from "@/units/rules-access/model/common";
import {
  CatalogueValue,
  CheckValue,
  LabellingValue,
  ReferenceItemValue,
  splitAfter,
} from "@/units/rules-access/model/values";
import {
  formatLabel,
  isCalendarDay,
  istDay,
  parseLabel,
  addDays,
} from "@/units/rules-access/library/time";
import { BUILDER, labellingAdd, provenance, refAdd } from "../helpers";

const prov = provenance();

describe("the label shape (BR5.2)", () => {
  it("accepts number.day and refuses every other form", () => {
    expect(LibraryLabel.safeParse("14.2026-04-01").success).toBe(true);
    for (const bad of [
      "14@2026-04-01",
      "14.2026-4-1",
      "0.2026-04-01",
      "14",
      "14.2026-04-01x",
      "a.2026-04-01",
      " 14.2026-04-01",
      "14.2026-04-01\n",
      "1234567890.2026-04-01",
    ]) {
      expect(LibraryLabel.safeParse(bad).success).toBe(false);
    }
  });

  it("parses only real days and uses only letters, digits, dots and hyphens", () => {
    expect(parseLabel("3.2026-02-29")).toBeUndefined();
    expect(parseLabel("3.2026-13-01")).toBeUndefined();
    expect(parseLabel("3.2028-02-29")).toEqual({ number: 3, day: "2028-02-29" });
    expect(formatLabel(14, "2026-04-01")).toMatch(/^[A-Za-z0-9.-]+$/);
    expect(isCalendarDay("2026-02-30")).toBe(false);
  });

  it("takes the IST calendar day, either side of midnight (NFR13.1)", () => {
    expect(istDay(new Date("2026-04-01T18:29:59Z"))).toBe("2026-04-01");
    expect(istDay(new Date("2026-04-01T18:30:00Z"))).toBe("2026-04-02");
    expect(istDay("2026-12-31T20:00:00Z")).toBe("2027-01-01");
    expect(addDays("2026-02-27", 2)).toBe("2026-03-01");
  });
});

describe("strict shapes refuse unknown fields at every level", () => {
  const change = {
    changeId: newId("ChangeId"),
    kind: "edit",
    status: "proposed",
    edits: [
      {
        targetType: "labelling-settings",
        targetKey: "settings",
        operation: "add",
        after: { a: 1 },
      },
    ],
    why: "why",
    source: "source",
    proposedBy: BUILDER,
    proposedAt: "2026-12-02T06:00:00Z",
    selfApproved: false,
  };

  it("RuleChange, its edits and the stored revision", () => {
    expect(RuleChange.safeParse(change).success).toBe(true);
    expect(RuleChange.safeParse({ ...change, extra: 1 }).success).toBe(false);
    expect(
      RuleChange.safeParse({ ...change, edits: [{ ...change.edits[0], extra: 1 }] }).success,
    ).toBe(false);
    expect(ItemEdit.safeParse({ ...change.edits[0], extra: 1 }).success).toBe(false);
    const revision = {
      itemType: "reference-item",
      itemKey: "gst-rate/medicines",
      revision: 1,
      value: { value: { rate: 0.12 } },
      ended: false,
      source: "s",
      effectiveFrom: "2026-01-01",
      owner: BUILDER,
      reviewDate: "2027-01-01",
      libraryVersion: 1,
    };
    expect(StoredRevision.safeParse(revision).success).toBe(true);
    expect(StoredRevision.safeParse({ ...revision, extra: 1 }).success).toBe(false);
    expect(StoredRevision.safeParse({ ...revision, revision: 0 }).success).toBe(false);
    expect(
      LibraryVersion.safeParse({
        number: 1,
        publishedAt: "2026-12-02T06:00:00Z",
        changeId: change.changeId,
        chainHash: "a".repeat(64),
        extra: 1,
      }).success,
    ).toBe(false);
  });

  it("limits a change set to 1 to 50,000 edits (BR6.5)", () => {
    expect(RuleChange.safeParse({ ...change, edits: [] }).success).toBe(false);
    const one = change.edits[0];
    expect(RuleChange.safeParse({ ...change, edits: Array(50_000).fill(one) }).success).toBe(true);
    expect(RuleChange.safeParse({ ...change, edits: Array(50_001).fill(one) }).success).toBe(false);
  });

  it("refuses a missing or oversized reason and source (BR2.2)", () => {
    expect(RuleChange.safeParse({ ...change, why: "" }).success).toBe(false);
    expect(RuleChange.safeParse({ ...change, why: "x".repeat(1001) }).success).toBe(false);
    expect(RuleChange.safeParse({ ...change, source: "x".repeat(501) }).success).toBe(false);
  });

  it("values of every kind refuse an unknown field", () => {
    expect(
      LabellingValue.safeParse({ complexCategories: [], medicalNecessityIsComplex: true, x: 1 })
        .success,
    ).toBe(false);
    expect(ReferenceItemValue.safeParse({ value: {}, x: 1 }).success).toBe(false);
    const entry = {
      kind: "drug",
      standardName: "Synthetic tablet",
      category: "Pharmacy (drugs)",
      synonyms: [],
      hospitalCodes: [],
    };
    expect(CatalogueValue.safeParse(entry).success).toBe(true);
    expect(CatalogueValue.safeParse({ ...entry, x: 1 }).success).toBe(false);
    expect(CatalogueValue.safeParse({ ...entry, packSize: 10 }).success).toBe(false); // drug details need a name
    expect(CatalogueValue.safeParse({ ...entry, genericName: "x", packSize: 10 }).success).toBe(
      true,
    );
  });
});

describe("provenance (BR1.1 to BR1.3)", () => {
  it("is complete, the review date not before the start day", () => {
    expect(Provenance.safeParse(prov).success).toBe(true);
    expect(Provenance.safeParse({ ...prov, extra: 1 }).success).toBe(false);
    expect(Provenance.safeParse({ ...prov, reviewDate: "2025-12-31" }).success).toBe(false);
    expect(Provenance.safeParse({ ...prov, reviewDate: prov.effectiveFrom }).success).toBe(true);
    expect(Provenance.safeParse({ ...prov, source: "" }).success).toBe(false);
    expect(Provenance.safeParse({ ...prov, source: "x".repeat(501) }).success).toBe(false);
    expect(Provenance.safeParse({ ...prov, owner: "someone" }).success).toBe(false);
  });

  it.each(["source", "effectiveFrom", "owner", "reviewDate"])(
    "an edit missing %s is refused as missing provenance, naming the field",
    (field) => {
      const after: Record<string, unknown> = { value: { rate: 0.12 }, ...prov };
      delete after[field];
      const split = splitAfter("reference-item", "gst-rate/medicines", after);
      expect(split.problems).toContainEqual({ field, reason: "missing", missingProvenance: true });
      expect(split.provenance).toBeUndefined();
    },
  );
});

describe("one edit's value (BR1.7, BR1.8, BR4.1, BR4.9)", () => {
  const check = (after: Record<string, unknown>, key = "chk_cal-01") =>
    validateEdit({ targetType: "check", targetKey: key, operation: "add", after });

  it("accepts a value of the list's shape", () => {
    expect(
      validateEdit(refAdd("nppa-ceiling", "k1", { ceilingPaisePerUnit: 180 }, { unit: "tablet" }))
        .problems,
    ).toEqual([]);
    expect(validateEdit(refAdd("gst-rate", "k1", { rate: 0.12 })).problems).toEqual([]);
    expect(validateEdit(labellingAdd()).problems).toEqual([]);
    expect(
      validateEdit(refAdd("grievance-timeline", "k1", { step: "billing-desk", days: 2 })).problems,
    ).toEqual([]);
  });

  it.each([
    [
      "a decimal price",
      refAdd("nppa-ceiling", "k1", { ceilingPaisePerUnit: 1.5 }, { unit: "tablet" }),
    ],
    [
      "a formatted price",
      refAdd("nppa-ceiling", "k1", { ceilingPaisePerUnit: "Rs 1.50" }, { unit: "tablet" }),
    ],
    ["a negative cap", refAdd("nppa-device-cap", "k1", { capPaise: -1 })],
    ["a rate over 1", refAdd("gst-rate", "k1", { rate: 1.2 })],
    ["a timeline of 0 days", refAdd("grievance-timeline", "k1", { step: "nppa", days: 0 })],
    ["a timeline of 366 days", refAdd("grievance-timeline", "k1", { step: "nppa", days: 366 })],
    // R-26: only the six ladder step keys; an insurer step is never one (BR6.4).
    [
      "a step outside the six keys",
      refAdd("grievance-timeline", "k1", { step: "insurer-grievance-cell", days: 15 }),
    ],
    [
      "a quantity over 100,000",
      refAdd("typical-consumable-quantity", "k1", { maxPerDay: 100_001 }),
    ],
    [
      "an unknown category",
      refAdd("keyword-rule", "k1", { category: "Nonsense", keywords: [], sectionHeadings: [] }),
    ],
    [
      "too many keywords",
      refAdd("keyword-rule", "k1", {
        category: "Taxes",
        keywords: Array(201).fill("x"),
        sectionHeadings: [],
      }),
    ],
    ["an unknown list", refAdd("not-a-list", "k1", { a: 1 })],
    ["an unknown field in a value", refAdd("gst-rate", "k1", { rate: 0.1, extra: 1 })],
    ["a missing unit on a price list", refAdd("nppa-ceiling", "k1", { ceilingPaisePerUnit: 5 })],
    ["a function-like value", refAdd("abbreviation", "k1", { expansion: "x", run: "() => 1" })],
    ["a reserved key", refAdd("gst-rate", "__proto__", { rate: 0.1 })],
    ["a setting with no declaration", refAdd("analysis-setting", "madeUpSetting", { value: 1 })],
    [
      "a setting out of range",
      refAdd("analysis-setting", "calculationTolerancePaise", { value: 5_000_000 }),
    ],
    [
      "a setting of the wrong type",
      refAdd("analysis-setting", "lowConfidenceNumbers", { value: "high" }),
    ],
  ])("refuses %s", (_label, edit) => {
    expect(validateEdit(edit).problems.length).toBeGreaterThan(0);
  });

  it("refuses an over-long source and a review date before the start day", () => {
    expect(
      validateEdit(refAdd("gst-rate", "k1", { rate: 0.1 }, {}, { source: "x".repeat(501) }))
        .problems.length,
    ).toBeGreaterThan(0);
    expect(
      validateEdit(refAdd("gst-rate", "k1", { rate: 0.1 }, {}, { reviewDate: "2025-01-01" }))
        .problems.length,
    ).toBeGreaterThan(0);
  });

  it("refuses a catalogue entry outside the shared vocabulary (BR1.7)", () => {
    const base = {
      kind: "drug",
      standardName: "Synthetic tablet",
      category: "Pharmacy (drugs)",
      synonyms: [],
      hospitalCodes: [],
    };
    const edit = (value: Record<string, unknown>) =>
      validateEdit({
        targetType: "catalogue-entry",
        targetKey: "synthetic-1",
        operation: "add",
        after: { ...value, ...prov },
      });
    expect(edit(base).problems).toEqual([]);
    expect(edit({ ...base, category: "Not a category" }).problems.length).toBeGreaterThan(0);
    expect(edit({ ...base, kind: "spaceship" }).problems.length).toBeGreaterThan(0);
    expect(edit({ ...base, feeType: "tip" }).problems.length).toBeGreaterThan(0);
    expect(edit({ ...base, deviceKind: "robot" }).problems.length).toBeGreaterThan(0);
    expect(edit({ ...base, synonyms: Array(101).fill("a") }).problems.length).toBeGreaterThan(0);
    expect(
      edit({ ...base, hospitalCodes: Array(201).fill({ hospital: "h", code: "c" }) }).problems
        .length,
    ).toBeGreaterThan(0);
    expect(
      validateEdit({
        targetType: "catalogue-entry",
        targetKey: "bad key!",
        operation: "add",
        after: { ...base, ...prov },
      }).problems.length,
    ).toBeGreaterThan(0);
  });

  it("never lets a check go live outside a promotion, and never without its record (BR4.1)", () => {
    const shadow = { state: "shadow", thresholds: {}, ...prov };
    expect(check(shadow).problems).toEqual([]);
    expect(check({ ...shadow, state: "live" }).problems.length).toBeGreaterThan(0);
    const promoted = { ...shadow, state: "live", promotionRecordId: newId("PromotionId") };
    expect(check(promoted).problems.length).toBeGreaterThan(0); // not a promotion
    expect(
      validateEdit(
        { targetType: "check", targetKey: "chk_cal-01", operation: "add", after: promoted },
        { allowLive: true, declarationSync: false },
      ).problems,
    ).toEqual([]);
    expect(
      CheckValue.safeParse({
        name: "n",
        family: "CAL",
        state: "shadow",
        thresholds: {},
        promotionRecordId: newId("PromotionId"),
      }).success,
    ).toBe(false);
    expect(
      CheckValue.safeParse({ name: "n", family: "CAL", state: "live", thresholds: {} }).success,
    ).toBe(false);
    expect(check(shadow, "chk_made-up").problems.length).toBeGreaterThan(0);
  });

  it("checks the operation's own fields", () => {
    const edit = (e: Partial<ItemEdit>): ItemEdit => ({
      targetType: "reference-item",
      targetKey: "gst-rate/k",
      operation: "add",
      ...e,
    });
    const after = { value: { rate: 0.1 }, ...prov };
    expect(
      validateEdit(edit({ operation: "add", beforeRevision: 1, after })).problems.length,
    ).toBeGreaterThan(0);
    expect(validateEdit(edit({ operation: "add" })).problems.length).toBeGreaterThan(0);
    expect(validateEdit(edit({ operation: "replace", after })).problems.length).toBeGreaterThan(0);
    expect(validateEdit(edit({ operation: "replace", beforeRevision: 1, after })).problems).toEqual(
      [],
    );
    expect(
      validateEdit(edit({ operation: "end", beforeRevision: 1 })).problems.length,
    ).toBeGreaterThan(0);
    expect(
      validateEdit(edit({ operation: "end", beforeRevision: 1, endOn: "2026-05-01" })).problems,
    ).toEqual([]);
    expect(
      validateEdit(edit({ operation: "end", beforeRevision: 1, endOn: "2026-05-01", after }))
        .problems.length,
    ).toBeGreaterThan(0);
    // Labelling settings are only replaced; a check is retired by the sync alone (BR1.5, BR4.3).
    expect(
      validateEdit({
        targetType: "labelling-settings",
        targetKey: "settings",
        operation: "end",
        beforeRevision: 1,
        endOn: "2026-05-01",
      }).problems.length,
    ).toBeGreaterThan(0);
    expect(
      validateEdit({
        targetType: "check",
        targetKey: "chk_cal-01",
        operation: "end",
        beforeRevision: 1,
        endOn: "2026-05-01",
      }).problems.length,
    ).toBeGreaterThan(0);
    expect(
      validateEdit(
        {
          targetType: "check",
          targetKey: "chk_cal-01",
          operation: "end",
          beforeRevision: 1,
          endOn: "2026-05-01",
        },
        { allowLive: false, declarationSync: true },
      ).problems,
    ).toEqual([]);
  });

  it("splits a reference key into list and key", () => {
    expect(splitReferenceKey("gst-rate/medicines")).toEqual({ list: "gst-rate", key: "medicines" });
    expect(splitReferenceKey("gst-rate")).toBeUndefined();
    expect(splitReferenceKey("/x")).toBeUndefined();
    expect(splitReferenceKey("x/")).toBeUndefined();
  });
});

describe("migrations (plan Step 3): numbered, forward-only, structure only", () => {
  const dir = path.join(process.cwd(), "migrations");
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort();

  it("are numbered 1, 2, 3 with no gap", () => {
    expect(files.length).toBeGreaterThanOrEqual(2);
    files.forEach((f, i) =>
      expect(f).toMatch(new RegExp(`^${String(i + 1).padStart(4, "0")}_[a-z0-9_]+\\.sql$`)),
    );
  });

  it("seed no library, check or account row and hold no secret", () => {
    for (const f of files) {
      const sql = readFileSync(path.join(dir, f), "utf8");
      expect(sql).not.toMatch(/\bINSERT\s+INTO\b/i);
      expect(sql).not.toMatch(/\bPASSWORD\b/i);
      expect(sql).not.toMatch(/\bDROP\s+(TABLE|COLUMN)\b/i);
      // The one delete right is the retention role's, which owns the narrow retention function
      // (0003; NFR7.8, security-design.md section 8); no other role is ever granted DELETE.
      const deleteGrants = sql.match(/\bGRANT\b[^;]*\bDELETE\b[^;]*;/gi) ?? [];
      for (const grant of deleteGrants) expect(grant).toMatch(/\bTO\s+hbc_retention\s*;$/i);
    }
  });
});

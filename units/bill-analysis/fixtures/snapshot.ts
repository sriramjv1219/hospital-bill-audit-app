import "server-only";
import type { RuleSnapshot } from "@/contracts/types/shapes";
import { RuleSnapshot as RuleSnapshotSchema } from "@/contracts/server/schemas/shapes";
import { deepFreeze } from "@/contracts/standins/operation";
import { CHECK_CODES, checkIdOf, type CheckCode } from "@/units/bill-analysis/checks/checkIds";
import { CATEGORIES, type Category } from "@/units/bill-analysis/model/billModel";
import type {
  CatalogueContent,
  CatalogueEntryAsRead,
  ReferenceItems,
} from "@/units/bill-analysis/model/snapshotContent";

/*
 * The fixture rule snapshot (code-generation plan Step 15; functional-spec.md section 16). It
 * stands in for rules-access (U9) until that unit is built. EVERY value below is invented for
 * software tests: the catalogue entries, hospital codes, abbreviations, keyword rules and all
 * reference lists (NPPA ceilings, device caps, GST rates, IRDAI lists, profile restrictions and
 * typical consumable quantities). None is a real price, cap or list entry, and none may be used
 * for a real bill.
 */

/** The fixture rule library version every model built with it records (contracts BR8.1). */
export const FIXTURE_RULE_LIBRARY_VERSION = "fixture-1";

/** The synthetic hospital the fixture catalogue's item codes were "seen at". */
export const FIXTURE_HOSPITAL = "Sample Care Hospital (synthetic)";

const at = (code: string) => [{ hospital: FIXTURE_HOSPITAL, code }];

function entry(
  entryId: string,
  name: string,
  category: Category,
  kind: CatalogueEntryAsRead["kind"],
  extra: Partial<CatalogueEntryAsRead> = {},
): CatalogueEntryAsRead {
  return { entryId, name, aliases: [], hospitalCodes: [], category, kind, ...extra };
}

const ENTRIES: CatalogueEntryAsRead[] = [
  entry("room-general-ward", "Room charges general ward", "Room & Boarding", "room", {
    aliases: ["General ward room charges", "Bed charges general ward"],
    hospitalCodes: at("RM001"),
  }),
  entry("room-twin-sharing", "Room charges twin sharing", "Room & Boarding", "room", {
    hospitalCodes: at("RM002"),
  }),
  entry("icu-bed", "ICU bed charges", "ICU/HDU", "room", { aliases: ["Intensive care bed"] }),
  entry("drug-paracetamol-500-tab", "Paracetamol 500 mg tablet", "Pharmacy (drugs)", "drug", {
    aliases: ["PCM 500 tab"],
    hospitalCodes: at("PH101"),
    maxPerDay: 4,
    drug: {
      genericName: "paracetamol",
      strength: "500 mg",
      dosageForm: "tablet",
      packSize: 10,
      ceilingKey: "nppa-paracetamol-500-tab",
    },
  }),
  entry("drug-ceftriaxone-1g-inj", "Ceftriaxone 1 g injection", "Pharmacy (drugs)", "drug", {
    hospitalCodes: at("PH103"),
    drug: {
      genericName: "ceftriaxone",
      strength: "1 g",
      dosageForm: "injection",
      packSize: 1,
      ceilingKey: "nppa-ceftriaxone-1g-inj",
    },
  }),
  entry("drug-pantoprazole-40-tab", "Pantoprazole 40 mg tablet", "Pharmacy (drugs)", "drug", {
    hospitalCodes: at("PH201"),
    drug: {
      genericName: "pantoprazole",
      strength: "40 mg",
      dosageForm: "tablet",
      packSize: 10,
      ceilingKey: "nppa-pantoprazole-40-tab",
    },
  }),
  entry("drug-ondansetron-4-inj", "Ondansetron 4 mg injection", "Pharmacy (drugs)", "drug", {
    hospitalCodes: at("PH202"),
    drug: { genericName: "ondansetron", strength: "4 mg", dosageForm: "injection", packSize: 1 },
  }),
  entry("consumable-iv-cannula-20g", "IV cannula 20G", "Medical Consumables", "consumable", {
    hospitalCodes: at("PH102"),
    irdaiList: "III",
  }),
  entry("consumable-attendant-kit", "Attendant kit", "Medical Consumables", "consumable", {
    irdaiList: "II",
  }),
  entry("consumable-nebuliser-kit", "Nebuliser kit", "Medical Consumables", "consumable", {
    irdaiList: "IV",
  }),
  // A List I (non-payable) item: never used for an IRDAI mapping (BR4.8).
  entry("consumable-gloves", "Disposable gloves", "Medical Consumables", "consumable", {
    irdaiList: "I",
  }),
  entry("fee-consultation", "Consultation fee", "Professional Fees", "fee", {
    hospitalCodes: [...at("CN001"), ...at("CN002")],
    feeType: "consultant-visit",
    maxPerDay: 1,
  }),
  entry("fee-surgeon", "Surgeon fee", "Professional Fees", "fee", {
    hospitalCodes: at("SG001"),
    feeType: "surgeon",
  }),
  entry("fee-anaesthetist", "Anaesthetist fee", "Anaesthesia", "fee", {
    feeType: "anaesthetist",
  }),
  entry("lab-cbc", "Complete blood count", "Laboratory", "investigation", {
    aliases: ["CBC", "Haemogram"],
    hospitalCodes: at("LB201"),
  }),
  entry("service-ot", "Operation theatre charges", "OT & Procedure", "service", {
    aliases: ["OT charges"],
    hospitalCodes: at("OT001"),
  }),
  entry("implant-des", "Drug eluting coronary stent", "Implants & Devices", "implant", {
    aliases: ["DES stent"],
    implant: { deviceKind: "coronary-stent", capKey: "nppa-des" },
  }),
  entry("implant-knee-total", "Total knee implant", "Implants & Devices", "implant", {
    implant: { deviceKind: "knee-implant", capKey: "nppa-knee-primary" },
  }),
  entry("package-lap-appendectomy", "Laparoscopic appendectomy package", "Package", "service"),
  entry(
    "admin-registration",
    "Registration charges",
    "Administrative & Registration",
    "administrative",
    {
      aliases: ["Registration fee"],
    },
  ),
  entry("service-hysterectomy", "Hysterectomy procedure charges", "OT & Procedure", "service", {
    profileRestriction: { gender: "female" },
  }),
];

const CATALOGUE: CatalogueContent = {
  schemaVersion: 1,
  entries: ENTRIES,
  abbreviations: {
    inj: "injection",
    tab: "tablet",
    tabs: "tablet",
    cap: "capsule",
    syp: "syrup",
    chgs: "charges",
    chg: "charges",
    consult: "consultation",
    pcm: "paracetamol",
  },
  keywordRules: [
    {
      category: "Room & Boarding",
      keywords: ["room", "bed charges", "ward"],
      sectionHeadings: ["room charges", "accommodation"],
    },
    { category: "ICU/HDU", keywords: ["icu", "hdu", "intensive care"], sectionHeadings: ["icu"] },
    { category: "Nursing", keywords: ["nursing"], sectionHeadings: ["nursing"] },
    {
      category: "Pharmacy (drugs)",
      keywords: ["tablet", "injection", "capsule", "syrup", "pharmacy return"],
      sectionHeadings: ["pharmacy", "medicines"],
    },
    {
      category: "Medical Consumables",
      keywords: ["gloves", "syringe", "cannula", "catheter"],
      sectionHeadings: ["consumables"],
    },
    {
      category: "Implants & Devices",
      keywords: ["implant", "stent"],
      sectionHeadings: ["implants"],
    },
    {
      category: "Laboratory",
      keywords: ["blood test", "culture", "lab"],
      sectionHeadings: ["laboratory", "investigations"],
    },
    {
      category: "Radiology & Imaging",
      keywords: ["x ray", "xray", "ct scan", "mri", "ultrasound"],
      sectionHeadings: ["radiology"],
    },
    {
      category: "Professional Fees",
      keywords: ["consultation", "doctor visit", "surgeon"],
      sectionHeadings: ["professional fees", "doctor fees"],
    },
    {
      category: "Administrative & Registration",
      keywords: ["registration", "file charges"],
      sectionHeadings: ["administrative"],
    },
    { category: "Diet & Nutrition", keywords: ["diet", "meals"], sectionHeadings: ["diet"] },
    { category: "Taxes", keywords: ["gst", "cgst", "sgst"], sectionHeadings: ["taxes"] },
    { category: "Discounts/Adjustments", keywords: ["discount", "round off"], sectionHeadings: [] },
    { category: "Package", keywords: ["package"], sectionHeadings: ["package"] },
  ],
};

const REFERENCE_ITEMS: ReferenceItems = {
  schemaVersion: 1,
  analysisSettings: {
    lowConfidenceNumbers: 0.85,
    lowConfidenceText: 0.7,
    pageLegibilityMin: 0.4,
    calculationTolerancePaise: 100,
    priceTolerancePaise: 0,
    nearDuplicatePageShare: 0.9,
    dayConvention: "calendar-days-inclusive",
    // Test-only values so DUP-03 and DUP-04 can be tested (functional-spec.md assumptions).
    maxConsultantVisitsPerDay: 1,
    repeatInvestigationWindowDays: 3,
    gstOnCeilingPrices: {
      "nppa-paracetamol-500-tab": 0.12,
      "nppa-ceftriaxone-1g-inj": 0.12,
      "nppa-pantoprazole-40-tab": 0.12,
      "nppa-des": 0.12,
      "nppa-knee-primary": 0.12,
    },
  },
  categories: [...CATEGORIES],
  nppaCeilings: {
    "nppa-paracetamol-500-tab": { ceilingPaisePerUnit: 180, unit: "tablet" },
    "nppa-ceftriaxone-1g-inj": { ceilingPaisePerUnit: 5_000, unit: "vial" },
    "nppa-pantoprazole-40-tab": { ceilingPaisePerUnit: 700, unit: "tablet" },
  },
  deviceCaps: {
    "nppa-des": { capPaise: 3_000_000 },
    "nppa-knee-primary": { capPaise: 5_500_000 },
  },
  gstRates: { medicines: 0.12, devices: 0.12 },
  irdaiLists: {
    II: ["consumable-attendant-kit"],
    III: ["consumable-iv-cannula-20g"],
    IV: ["consumable-nebuliser-kit"],
  },
  itemProfileRestrictions: { "service-hysterectomy": { genders: ["female"] } },
  typicalConsumableQuantities: { "consumable-iv-cannula-20g": { maxPerDay: 2 } },
};

/** The checks that run in shadow (Functional Design Q8 A); every other check is live. */
const SHADOW: ReadonlySet<CheckCode> = new Set<CheckCode>([
  "DUP-03",
  "DUP-04",
  "DUP-05",
  "PKG-02",
  "PKG-03",
  "CLN-01",
  "CON-03",
]);

function buildFixtureSnapshot(): RuleSnapshot {
  const parsed = RuleSnapshotSchema.safeParse({
    schemaVersion: 1,
    ruleLibraryVersion: FIXTURE_RULE_LIBRARY_VERSION,
    referenceDataVersions: {
      catalogue: "fixture-1",
      "nppa-ceilings": "fixture-1",
      "nppa-device-caps": "fixture-1",
      "gst-rates": "fixture-1",
      "irdai-lists": "fixture-1",
      "item-profile-restrictions": "fixture-1",
      "typical-consumable-quantities": "fixture-1",
    },
    checks: CHECK_CODES.map((code) => ({
      checkId: checkIdOf(code),
      state: SHADOW.has(code) ? "shadow" : "live",
      thresholds: {},
    })),
    referenceItems: REFERENCE_ITEMS,
    catalogue: CATALOGUE,
    labellingSettings: { complexCategories: [], medicalNecessityIsComplex: true },
  });
  if (!parsed.success) throw new Error("fixture rule snapshot does not match RuleSnapshot");
  return parsed.data;
}

/** The fixture rule snapshot: synthetic, deep-frozen, so one version always has one content (BR8.2). */
export const FIXTURE_SNAPSHOT: RuleSnapshot = deepFreeze(buildFixtureSnapshot());

/**
 * The generator inputs of one synthetic test bill (accuracy-runner security-design.md section 2.1;
 * TS-6), and how a test set chooses them from one seed. Every item, amount, date and label below is
 * invented for software tests; none comes from a real or redacted bill, and no amount is a real price
 * (team.md Testing Posture). The inputs fully decide every byte of every file of the bill.
 */
import { createHash } from "node:crypto";
import { seededRandom } from "../raster";
import { GENERATOR_VERSION } from "./version";

/** One printed line, as `generator-inputs.json` holds it. Money in whole paise. */
export interface InputLine {
  code: string;
  description: string;
  category: string;
  quantity: number;
  ratePaise: number;
  netPaise: number;
  serviceDate: string;
}

/** A planted issue: the check whose issue it is and the lines it sits on (none: the whole bill). */
export interface PlantedIssue {
  checkId: string;
  lines: { page: number; line: number }[];
}

/** `generator-inputs.json`. */
export interface GeneratorInputs {
  schemaVersion: 1;
  generatorVersion: string;
  testBillId: string;
  seed: number;
  template: string;
  format: "pdf" | "photo";
  captureQuality: "digital" | "good" | "poor";
  capture?: { skewDegrees: number; specks: number; dropout: number };
  coverage: { state: string; hospitalType: string; procedure: string };
  bill: {
    billNumber: string;
    admissionDate: string;
    dischargeDate: string;
    grossTotalPaise: number;
    /** A printed balance due; only a bill with a planted `chk_cal-07` issue prints one. */
    balanceDuePaise?: number;
  };
  pages: { lines: InputLine[] }[];
  plantedIssues: PlantedIssue[];
}

/**
 * The checks the generator plants an issue for (FR16.12; plan Step 7). Each is planted so that a
 * bill-analysis check finds it with the bill's own values only, whatever the rule snapshot holds:
 * - `chk_cal-01`: one line whose amount is not quantity x rate (a line check);
 * - `chk_cal-03`: a printed gross total that is not the sum of the lines (a whole-bill check);
 * - `chk_cal-07`: a printed balance due that is not the bill total less credits (a whole-bill check);
 * - `chk_dup-01`: one line printed twice, same item, date, quantity and amount (a line check);
 * - `chk_los-01`: room days billed beyond the days of stay (a line check);
 * - `chk_los-03`: one charge dated after discharge (a line check).
 * The other bill-analysis checks need reference data from the rule snapshot, a second document
 * (a discharge summary, a receipt, an interim or pharmacy bill) or fields this one-document bill
 * does not print, so they are not planted by this generator version.
 */
export const PLANTED_CHECKS = [
  "chk_cal-01",
  "chk_cal-03",
  "chk_cal-07",
  "chk_dup-01",
  "chk_los-01",
  "chk_los-03",
] as const;
/** A check the generator plants issues for (Q6 A). */
export type PlantedCheck = (typeof PLANTED_CHECKS)[number];

/** The made-up hospital every synthetic bill names. */
export const HOSPITAL = { name: "Sample Care Hospital (synthetic)", city: "Bengaluru" } as const;

const STATES = ["karnataka", "maharashtra", "tamil-nadu", "delhi", "west-bengal"] as const;
const HOSPITAL_TYPES = ["private", "trust", "government"] as const;

interface Item {
  readonly code: string;
  readonly description: string;
  readonly category: string;
  readonly ratePaise: number;
  readonly quantity: (stayDays: number) => number;
}

const once = () => 1;
const ROOM: Item = {
  code: "RM001",
  description: "Room charges, general ward",
  category: "Room & Boarding",
  ratePaise: 250_000,
  quantity: (days) => days,
};

/** Made-up items per bill template. Rates are invented and are not real prices. */
const ITEMS: Record<string, readonly Item[]> = {
  "general-ward": [
    {
      code: "CN001",
      description: "Consultation fee",
      category: "Professional Fees",
      ratePaise: 120_000,
      quantity: once,
    },
    {
      code: "NS401",
      description: "Nursing charges",
      category: "Nursing",
      ratePaise: 80_000,
      quantity: (d) => d,
    },
    {
      code: "LB201",
      description: "Complete blood count",
      category: "Laboratory",
      ratePaise: 45_000,
      quantity: once,
    },
    {
      code: "LB202",
      description: "Liver function test",
      category: "Laboratory",
      ratePaise: 90_000,
      quantity: once,
    },
    {
      code: "RD301",
      description: "Chest X-ray",
      category: "Radiology & Imaging",
      ratePaise: 60_000,
      quantity: once,
    },
    {
      code: "PH101",
      description: "Paracetamol 500 mg tablet",
      category: "Pharmacy (drugs)",
      ratePaise: 200,
      quantity: () => 10,
    },
    {
      code: "PH103",
      description: "Ceftriaxone 1 g injection",
      category: "Pharmacy (drugs)",
      ratePaise: 5_500,
      quantity: () => 4,
    },
    {
      code: "PH105",
      description: "Pantoprazole 40 mg tablet",
      category: "Pharmacy (drugs)",
      ratePaise: 850,
      quantity: () => 10,
    },
    {
      code: "CS301",
      description: "IV cannula 20G",
      category: "Medical Consumables",
      ratePaise: 15_000,
      quantity: () => 2,
    },
    {
      code: "DT501",
      description: "Diet charges",
      category: "Diet & Nutrition",
      ratePaise: 30_000,
      quantity: (d) => d,
    },
  ],
  surgical: [
    {
      code: "OT001",
      description: "Operation theatre charges",
      category: "OT & Procedure",
      ratePaise: 2_500_000,
      quantity: once,
    },
    {
      code: "SG001",
      description: "Surgeon fee",
      category: "Professional Fees",
      ratePaise: 1_500_000,
      quantity: once,
    },
    {
      code: "SG002",
      description: "Laparoscopic procedure charges",
      category: "OT & Procedure",
      ratePaise: 12_000_000,
      quantity: once,
    },
    {
      code: "AN001",
      description: "Anaesthesia charges",
      category: "Anaesthesia",
      ratePaise: 800_000,
      quantity: once,
    },
    {
      code: "LB201",
      description: "Complete blood count",
      category: "Laboratory",
      ratePaise: 45_000,
      quantity: once,
    },
    {
      code: "PH103",
      description: "Ceftriaxone 1 g injection",
      category: "Pharmacy (drugs)",
      ratePaise: 5_500,
      quantity: () => 6,
    },
    {
      code: "PH106",
      description: "Ondansetron 4 mg injection",
      category: "Pharmacy (drugs)",
      ratePaise: 2_200,
      quantity: () => 3,
    },
    {
      code: "CS302",
      description: "Surgical gloves, pair",
      category: "Medical Consumables",
      ratePaise: 4_000,
      quantity: () => 6,
    },
    {
      code: "NS401",
      description: "Nursing charges",
      category: "Nursing",
      ratePaise: 80_000,
      quantity: (d) => d,
    },
  ],
};

/** The procedure label of each template, for the coverage counts. */
const PROCEDURES: Record<string, string> = {
  "general-ward": "fever-care",
  surgical: "laparoscopic-appendectomy",
};

/** Photo settings by capture quality; the noise seed comes from the bill's seed. */
const CAPTURE: Record<"good" | "poor", { skewDegrees: number; specks: number; dropout: number }> = {
  good: { skewDegrees: 0.6, specks: 0.002, dropout: 0.01 },
  poor: { skewDegrees: 3.5, specks: 0.04, dropout: 0.2 },
};

const DAY_MS = 86_400_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** A deterministic ID of `prefix` and 22 URL-safe characters from the SHA-256 of `parts`. */
export function stableId(prefix: string, ...parts: readonly (string | number)[]): string {
  const digest = createHash("sha256").update(parts.join("\u0000")).digest("base64url");
  return `${prefix}${digest.slice(0, 22)}`;
}

/** The days of stay, counted inclusively as bill-analysis does (calendar-days-inclusive). */
export function stayDays(admissionDate: string, dischargeDate: string): number {
  return Math.round((Date.parse(dischargeDate) - Date.parse(admissionDate)) / DAY_MS) + 1;
}

function line(item: Item, days: number, date: string): InputLine {
  const quantity = item.quantity(days);
  return {
    code: item.code,
    description: item.description,
    category: item.category,
    quantity,
    ratePaise: item.ratePaise,
    netPaise: quantity * item.ratePaise,
    serviceDate: date,
  };
}

/** Splits the lines into pages of at most `perPage` lines. */
function paginate(lines: InputLine[], pageCount: number): { lines: InputLine[] }[] {
  const perPage = Math.ceil(lines.length / pageCount);
  return Array.from({ length: pageCount }, (_, i) => ({
    lines: lines.slice(i * perPage, (i + 1) * perPage),
  })).filter((p, i) => i === 0 || p.lines.length > 0);
}

/** Plants one issue in the lines, returning the line indexes (0-based, before pagination) it is on. */
function plant(check: PlantedCheck | undefined, lines: InputLine[], days: number): number[] {
  if (check === "chk_cal-01") {
    const i = lines.findIndex((l) => l.category !== "Room & Boarding");
    lines[i] = { ...lines[i], netPaise: lines[i].netPaise + 50_000 };
    return [i];
  }
  if (check === "chk_dup-01") {
    const i = lines.findIndex((l) => l.category === "Laboratory");
    lines.splice(i + 1, 0, { ...lines[i] });
    return [i, i + 1];
  }
  if (check === "chk_los-01") {
    const i = lines.findIndex((l) => l.category === "Room & Boarding");
    const quantity = days + 2;
    lines[i] = { ...lines[i], quantity, netPaise: quantity * lines[i].ratePaise };
    return [i];
  }
  if (check === "chk_los-03") {
    const i = lines.findIndex((l) => l.category !== "Room & Boarding");
    const after = isoDay(Date.parse(lines[0].serviceDate) + days * DAY_MS);
    lines[i] = { ...lines[i], serviceDate: after };
    return [i];
  }
  return [];
}

/** Where line `index` (0-based, in print order) lands after pagination: page and line, 1-based. */
function placeOf(pages: { lines: InputLine[] }[], index: number): { page: number; line: number } {
  let rest = index;
  for (const [p, page] of pages.entries()) {
    if (rest < page.lines.length) return { page: p + 1, line: rest + 1 };
    rest -= page.lines.length;
  }
  throw new Error("line index outside the bill");
}

/**
 * The inputs of bill `index` of a test set made from `setSeed`. Bills cycle through the planted
 * checks and one clean slot, then through the formats (a digital PDF, a good photo, a poor photo), so
 * every planted issue appears with every format and a 500-bill set holds at least 10 bills with each
 * issue and at least 30 without (FR16.12).
 */
export function inputsFor(setSeed: number, index: number): GeneratorInputs {
  const seed = (Math.imul(setSeed ^ 0x9e3779b9, 0x85ebca6b) + index * 0x27d4eb2f) >>> 0;
  const random = seededRandom(seed);
  const pick = <T>(list: readonly T[]) => list[Math.floor(random() * list.length)];
  const slots = PLANTED_CHECKS.length + 1;
  const check = PLANTED_CHECKS[index % slots] as PlantedCheck | undefined;
  const kind = Math.floor(index / slots) % 3;
  const format = kind === 0 ? "pdf" : "photo";
  const captureQuality = kind === 0 ? "digital" : kind === 1 ? "good" : "poor";
  const template = pick(Object.keys(ITEMS).sort());

  const admission = Date.parse("2026-09-01") + Math.floor(random() * 60) * DAY_MS;
  const days = 2 + Math.floor(random() * 4);
  const admissionDate = isoDay(admission);
  const dischargeDate = isoDay(admission + (days - 1) * DAY_MS);
  const dateOf = (i: number) => isoDay(admission + (i % days) * DAY_MS);

  const pool = [...ITEMS[template]];
  const count = Math.min(pool.length, 4 + Math.floor(random() * 5));
  const chosen: Item[] = [];
  while (chosen.length < count) chosen.push(pool.splice(Math.floor(random() * pool.length), 1)[0]);
  if (!chosen.some((i) => i.category === "Laboratory"))
    chosen[chosen.length - 1] = ITEMS[template].find((i) => i.category === "Laboratory")!;
  const lines = [ROOM, ...chosen].map((item, i) => line(item, days, dateOf(i)));

  const planted = plant(check, lines, days);
  const sum = lines.reduce((s, l) => s + l.netPaise, 0);
  const grossTotalPaise = check === "chk_cal-03" ? sum + 100_000 : sum;
  const pages = paginate(lines, 1 + Math.floor(random() * 3));
  const testBillId = stableId("tbl_", "accuracy-test-bill", setSeed, index);

  return {
    schemaVersion: 1,
    generatorVersion: GENERATOR_VERSION,
    testBillId,
    seed,
    template,
    format,
    captureQuality,
    ...(format === "photo" ? { capture: CAPTURE[captureQuality as "good" | "poor"] } : {}),
    coverage: {
      state: pick(STATES),
      hospitalType: pick(HOSPITAL_TYPES),
      procedure: PROCEDURES[template],
    },
    bill: {
      billNumber: `SYN-${testBillId
        .slice(4, 12)
        .toUpperCase()
        .replace(/[^A-Z0-9]/g, "X")}`,
      admissionDate,
      dischargeDate,
      grossTotalPaise,
      ...(check === "chk_cal-07" ? { balanceDuePaise: grossTotalPaise + 50_000 } : {}),
    },
    pages,
    plantedIssues: check ? [{ checkId: check, lines: planted.map((i) => placeOf(pages, i)) }] : [],
  };
}

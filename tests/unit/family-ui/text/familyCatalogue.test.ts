// family-ui code generation Step 12 (CN-FU4; BR9.1, BR9.3; NFR17.1): the family sections of the
// text catalogue, the scan that keeps every family string in the catalogue, and the shared ₹ and
// IST formats the screens use.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { formatIstDate, formatIstDateTime } from "@/contracts/shared/format/dateTime";
import { formatRupees } from "@/contracts/shared/format/money";
import { DOCUMENT_TYPES } from "@/contracts/server/schemas/shapes";
import { hasText, t, tf, TEXT, type TextKey } from "@/text/catalogue";

const ROOT = path.resolve(__dirname, "../../../..");
const FAMILY_DIR = path.join(ROOT, "units/family-ui");

const SECTIONS = [
  "start",
  "consent",
  "upload",
  "progress",
  "confirm",
  "report",
  "lines",
  "finding",
  "desk",
  "letters",
  "finish",
  "session",
  "pdf",
] as const;

/** Every .ts and .tsx file under a folder (none yet is fine: the screens come in later steps). */
function sourceFiles(dir: string): string[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  return entries.flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return sourceFiles(full);
    return /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

/** The catalogue keys a source text names through `t("…")`, `tf("…", …)` or a `key: "family.…"`. */
export function keysNamedIn(source: string): string[] {
  const keys: string[] = [];
  for (const m of source.matchAll(/\btf?\(\s*"([^"]+)"/g)) keys.push(m[1]!);
  for (const m of source.matchAll(/"((?:family|start|error)\.[a-z0-9.-]+[a-z0-9])"/gi)) {
    keys.push(m[1]!);
  }
  return [...new Set(keys)];
}

/**
 * User-facing literals in a source text: JSX text between tags with a letter in it, and the
 * `aria-label`, `title`, `placeholder` and `alt` attributes given a plain string.
 */
export function literalsIn(source: string): string[] {
  const found: string[] = [];
  for (const m of source.matchAll(/>([^<>{}=;()]*[A-Za-z][^<>{}=;()]*)</g)) {
    const text = m[1]!.trim();
    if (text) found.push(text);
  }
  for (const m of source.matchAll(
    /\b(?:aria-label|title|placeholder|alt)="([^"]*[A-Za-z][^"]*)"/g,
  )) {
    found.push(m[1]!);
  }
  return found;
}

describe("the family catalogue sections (CN-FU4)", () => {
  it.each(SECTIONS.map((s) => [s]))("has a non-empty family.%s section", (section) => {
    const keys = Object.keys(TEXT).filter((k) => k.startsWith(`family.${section}.`));
    expect(keys.length).toBeGreaterThan(0);
    for (const k of keys) expect(TEXT[k as TextKey].trim().length).toBeGreaterThan(0);
  });

  it("holds the two offline texts, the session-check text and the R-12 drop text", () => {
    expect(t("family.offline.report-kept")).toBe("You're offline. Your report is still here.");
    expect(t("family.offline.work-kept")).toMatch(/^You're offline\. Everything you've done/);
    expect(t("family.session.check-unanswered")).toBe(
      "We can't check your session right now. Your work is kept.",
    );
    expect(hasText("family.upload.other-check-file")).toBe(true);
  });

  it("says that we never contact anyone, in the report and letters sections (BR9.8, OQ-FU6)", () => {
    const line = "We never contact the hospital or anyone else for you.";
    expect(t("family.report.no-contact")).toBe(line);
    expect(t("family.letters.no-contact")).toBe(line);
  });

  it("names every document type the upload screen may show", () => {
    for (const type of DOCUMENT_TYPES) expect(hasText(`family.upload.type.${type}`)).toBe(true);
  });

  it("keeps the skeleton keys and the test-version line until the skeleton goes (Step 61)", () => {
    for (const key of ["start.heading", "upload.heading", "progress.heading", "report.heading"]) {
      expect(hasText(key)).toBe(true);
    }
    expect(t("app.skeleton-note")).toMatch(/made-up bills only/);
  });

  it("fills every slot of a family entry and leaves a missing one in view", () => {
    expect(tf("family.steps.position", { current: 2, total: 3, name: "Review" })).toBe(
      "Step 2 of 3: Review",
    );
    expect(tf("family.progress.estimate", { minutes: 3 })).toBe(
      "About 3 minutes left. You can stay on this page.",
    );
    expect(tf("family.upload.row.sending", {})).toBe("Uploading {percent}%");
  });
});

describe("family modules use the catalogue only (BR9.1)", () => {
  const files = sourceFiles(FAMILY_DIR);

  it.each(files.length ? files.map((f) => [path.relative(ROOT, f)]) : [["(no family module yet)"]])(
    "%s names only catalogue keys and holds no user-facing literal",
    (relative) => {
      if (relative.startsWith("(")) return;
      const source = readFileSync(path.join(ROOT, relative), "utf8");
      for (const key of keysNamedIn(source))
        expect({ key, known: hasText(key) }).toEqual({ key, known: true });
      expect(literalsIn(source)).toEqual([]);
    },
  );

  it("finds a key that is missing and a literal a component holds (the scan works)", () => {
    const sample = `t("family.start.heading"); tf("family.nope.missing", {});
      return <p>Check my bill</p>; <button aria-label="Close panel" />; <b>{t("x")}</b>`;
    const keys = keysNamedIn(sample);
    expect(keys).toEqual(expect.arrayContaining(["family.start.heading", "family.nope.missing"]));
    expect(keys.filter((k) => !hasText(k))).toEqual(
      ["family.nope.missing", "x"].filter((k) => keys.includes(k)),
    );
    expect(literalsIn(sample)).toEqual(["Check my bill", "Close panel"]);
  });
});

describe("₹ and IST through the shared formatters (BR9.3)", () => {
  it("writes paise as ₹ with lakh grouping and no decimals for whole rupees", () => {
    expect(formatRupees(12_000_000)).toBe("₹1,20,000");
    expect(formatRupees(24_860_000)).toBe("₹2,48,600");
    expect(formatRupees(184_050)).toBe("₹1,840.50");
  });

  it("writes instants in IST", () => {
    expect(formatIstDateTime("2026-10-09T06:45:00Z")).toBe("9 Oct 2026, 12:15 IST");
    expect(formatIstDate("2026-10-09T20:00:00Z")).toBe("10 Oct 2026");
  });
});

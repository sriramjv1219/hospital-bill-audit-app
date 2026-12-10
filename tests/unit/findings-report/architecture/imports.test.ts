// Architecture: what findings-report may import and call (plan Step 23; NFR7.4, NFR7.5, NFR8.1,
// TS-9). The checks read source files only.
import path from "node:path";
import { importsOf, read, rel, ROOT, sourceFiles, UNIT_DIR, withoutComments } from "./sources";

const UNIT_FILES = sourceFiles(UNIT_DIR);
const INTERNAL_FILES = sourceFiles(path.join(ROOT, "app/internal"));

/** The module prefixes findings-report may import (contracts, itself, and zod for its schemas). */
const ALLOWED_PREFIXES = ["@/contracts/", "@/units/findings-report/", "./", "../"];
const ALLOWED_PACKAGES = new Set(["zod", "server-only"]);
/** The one Node built-in, and the one file allowed it: the store's TLS check. */
const ALLOWED_BUILTINS: Record<string, string> = {
  "node:tls": "units/findings-report/store/tls.ts",
};

const FORBIDDEN_CALLS = [
  /\bfetch\s*\(/,
  /\bXMLHttpRequest\b/,
  /\bWebSocket\b/,
  /\bEventSource\b/,
  /\bnavigator\.sendBeacon\b/,
];
const AI_CLIENTS =
  /openai|anthropic|@google\/generative-ai|@aws-sdk\/client-bedrock|langchain|ollama/i;

describe("findings-report imports (NFR7.4)", () => {
  it("has source files to check", () => {
    expect(UNIT_FILES.length).toBeGreaterThan(40);
  });

  it.each(UNIT_FILES.map((f) => [rel(f), f]))(
    "%s imports only contracts, its own modules and zod",
    (name, file) => {
      for (const spec of importsOf(read(file))) {
        if (ALLOWED_BUILTINS[spec]) {
          expect(name).toBe(ALLOWED_BUILTINS[spec]);
          continue;
        }
        const allowed =
          ALLOWED_PACKAGES.has(spec) || ALLOWED_PREFIXES.some((prefix) => spec.startsWith(prefix));
        expect({ file: name, spec, allowed }).toEqual({ file: name, spec, allowed: true });
      }
    },
  );

  it("makes no network call and loads no AI client: its only outbound calls are the store and rules-access", () => {
    for (const file of UNIT_FILES) {
      const code = withoutComments(read(file));
      for (const pattern of FORBIDDEN_CALLS)
        expect({ file: rel(file), hit: pattern.test(code) }).toEqual({
          file: rel(file),
          hit: false,
        });
      for (const spec of importsOf(code)) {
        expect(spec).not.toMatch(AI_CLIENTS);
        expect(spec).not.toMatch(/^(node:)?(http|https|http2|net|dgram)$/);
      }
    }
    // The facade's two dependencies are the store and the rules-access timelines reader.
    const facade = read(path.join(UNIT_DIR, "facade/findingsReportUnit.ts"));
    expect(facade).toMatch(/store: ReportStore/);
    expect(facade).toMatch(/rulesAccess: TimelinesSource/);
  });

  it("is not imported by any internal route or internal API (NFR7.4)", () => {
    expect(INTERNAL_FILES.length).toBeGreaterThan(0);
    for (const file of INTERNAL_FILES)
      for (const spec of importsOf(read(file))) expect(spec).not.toMatch(/findings-report/);
  });
});

describe("checkWording (TS-9, NFR7.5)", () => {
  const file = path.join(UNIT_DIR, "checkWording/index.ts");
  const code = withoutComments(read(file));

  it("imports only the wording-rules module", () => {
    expect(importsOf(read(file))).toEqual(["@/units/findings-report/wording/wordingRules"]);
    const rules = read(path.join(UNIT_DIR, "wording/wordingRules.ts"));
    expect(importsOf(rules)).toEqual([]);
  });

  it("uses no network or storage API and keeps no state between calls", () => {
    for (const pattern of [
      ...FORBIDDEN_CALLS,
      /\blocalStorage\b/,
      /\bsessionStorage\b/,
      /\bindexedDB\b/,
      /\bdocument\.cookie\b/,
      /\bcaches\b/,
      /\bconsole\./,
      /server-only/,
    ])
      expect(pattern.test(code)).toBe(false);
  });
});

describe("the wording approval script (cicd-pipeline section 2)", () => {
  it("imports only node: built-ins", () => {
    const script = read(path.join(ROOT, "scripts/check-wording-approval.mjs"));
    const imports = importsOf(script);
    expect(imports.length).toBeGreaterThan(0);
    for (const spec of imports) expect(spec).toMatch(/^node:/);
  });
});

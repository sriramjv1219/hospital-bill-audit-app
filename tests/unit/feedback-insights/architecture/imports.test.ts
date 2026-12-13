// Architecture: what feedback-insights may import (plan Step 22, the import rules of Step 1;
// security-design sections 2 and 3; NFR7.7, NFR7.8, TS-9). The checks read source files only, so
// they hold even if a lint rule is switched off.
import path from "node:path";
import { importsOf, read, rel, ROOT, sourceFiles, UNIT_DIR, withoutComments } from "./sources";

const UNIT_FILES = sourceFiles(UNIT_DIR);
const SCRIPT_FILES = sourceFiles(path.join(ROOT, "scripts/feedback-insights"));
/** Every application file outside this unit that could import it. */
const OUTSIDE_FILES = ["app", "contracts", "units", "scripts", "lib", "components"]
  .flatMap((dir) => {
    try {
      return sourceFiles(path.join(ROOT, dir));
    } catch {
      return [];
    }
  })
  .filter((file) => !rel(file).startsWith("units/feedback-insights/"));

const ALLOWED_PREFIXES = ["@/contracts/", "@/units/feedback-insights/", "./", "../"];
const ALLOWED_PACKAGES = new Set(["zod", "server-only"]);
/** The modules only some files may import, and which files. */
const RESTRICTED: Record<string, readonly string[]> = {
  pg: ["units/feedback-insights/store/pg/pool.ts", "units/feedback-insights/store/migrate.ts"],
  "node:fs": ["units/feedback-insights/store/migrate.ts"],
  "node:path": ["units/feedback-insights/store/migrate.ts"],
  // The migration checksum only; IDs come from the contracts newId.
  "node:crypto": ["units/feedback-insights/store/migrate.ts"],
};

/** The four record-store clients and the folders allowed to import each (NFR7.7). */
const CLIENT_IMPORTERS: Record<string, readonly string[]> = {
  writerClient: [
    "units/feedback-insights/consent/",
    "units/feedback-insights/insurance/",
    "units/feedback-insights/store/pg/",
  ],
  readerClient: ["units/feedback-insights/quality/", "units/feedback-insights/store/pg/"],
  deletionClient: ["units/feedback-insights/deletion/", "units/feedback-insights/store/pg/"],
  // store/pg/pgRecordStore.ts composes all four clients, each on its own role pool.
  totalClient: [
    "scripts/feedback-insights/insurance-total.ts",
    "units/feedback-insights/store/pg/",
  ],
};

const NETWORK_CALLS = [/\bfetch\s*\(/, /\bXMLHttpRequest\b/, /\bWebSocket\b/, /\bsendBeacon\b/];

describe("feedback-insights imports (TS-9, Step 1)", () => {
  it("has source files to check", () => {
    expect(UNIT_FILES.length).toBeGreaterThan(25);
    expect(SCRIPT_FILES.length).toBe(4);
  });

  it.each(UNIT_FILES.map((f) => [rel(f), f]))(
    "%s imports only contracts, its own modules, zod and its allowed modules",
    (name, file) => {
      for (const spec of importsOf(read(file))) {
        if (RESTRICTED[spec]) {
          expect({ file: name, spec, allowed: RESTRICTED[spec].includes(name) }).toEqual({
            file: name,
            spec,
            allowed: true,
          });
          continue;
        }
        const allowed =
          ALLOWED_PACKAGES.has(spec) || ALLOWED_PREFIXES.some((prefix) => spec.startsWith(prefix));
        expect({ file: name, spec, allowed }).toEqual({ file: name, spec, allowed: true });
      }
    },
  );

  it("never imports the app, another unit or KeyedStore", () => {
    for (const file of UNIT_FILES)
      for (const spec of importsOf(read(file))) {
        expect(spec).not.toMatch(/^@\/app(\/|$)/);
        expect(spec).not.toMatch(/^@\/units\/(?!feedback-insights(\/|$))/);
        expect(spec).not.toMatch(/(^|\/)contracts\/server\/store\/keyedStore$/);
      }
  });

  it("makes no network call of its own", () => {
    for (const file of UNIT_FILES) {
      const code = withoutComments(read(file));
      for (const pattern of NETWORK_CALLS)
        expect({ file: rel(file), hit: pattern.test(code) }).toEqual({
          file: rel(file),
          hit: false,
        });
      for (const spec of importsOf(code)) expect(spec).not.toMatch(/^(node:)?(http|https|net)$/);
    }
  });

  it("keeps pg inside store/pg, store/migrate.ts and scripts/feedback-insights (NFR7.7)", () => {
    for (const file of OUTSIDE_FILES) {
      const name = rel(file);
      if (name.startsWith("scripts/")) continue;
      // The other units with a database of their own (rules-access, accuracy-runner) are their
      // own business; nothing outside them and this unit imports the feedback-insights pool.
      for (const spec of importsOf(read(file)))
        expect({ file: name, spec, hit: /feedback-insights\/store\/pg\//.test(spec) }).toEqual({
          file: name,
          spec,
          hit: false,
        });
    }
  });

  it.each(Object.entries(CLIENT_IMPORTERS))(
    "the %s is imported only where its role belongs (NFR7.7)",
    (client, allowed) => {
      const importers = [...UNIT_FILES, ...SCRIPT_FILES, ...OUTSIDE_FILES]
        .filter((file) =>
          importsOf(read(file)).some((spec) => new RegExp(`store/pg/${client}$`).test(spec)),
        )
        .map(rel);
      for (const name of new Set(importers))
        expect({ client, name, ok: allowed.some((a) => name.startsWith(a)) }).toEqual({
          client,
          name,
          ok: true,
        });
    },
  );

  it("the composed record store gives each client its own role pool", () => {
    const store = withoutComments(read(path.join(UNIT_DIR, "store/pg/pgRecordStore.ts")));
    for (const role of ["writer", "reader", "deletion", "total"]) {
      const client = `create${role[0].toUpperCase()}${role.slice(1)}Client`;
      expect(store).toMatch(new RegExp(`${client}\\(pools\\.${role}\\)`));
    }
  });

  it("no file outside feedback-insights and test-set-quality imports groupedRatings (NFR7.8)", () => {
    for (const file of OUTSIDE_FILES) {
      const name = rel(file);
      if (name.startsWith("units/test-set-quality/")) continue;
      const code = withoutComments(read(file));
      expect({ file: name, hit: /import\s*\{[^}]*\bgroupedRatings\b[^}]*\}/.test(code) }).toEqual({
        file: name,
        hit: false,
      });
    }
  });
});

describe("no usage-reporting package (team.md, NFR8.1)", () => {
  const USAGE_REPORTING =
    /^(@vercel\/analytics|@vercel\/speed-insights|posthog|mixpanel|@segment\/|analytics-node|react-ga|@sentry\/|@datadog\/browser|newrelic|@amplitude\/|logrocket|hotjar|@next\/third-parties)/;

  it("the unit and its commands import none", () => {
    for (const file of [...UNIT_FILES, ...SCRIPT_FILES])
      for (const spec of importsOf(read(file))) expect(spec).not.toMatch(USAGE_REPORTING);
  });

  it("package.json lists none", () => {
    const pkg = JSON.parse(read(path.join(ROOT, "package.json"))) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const names = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.devDependencies ?? {}),
    ];
    for (const name of names) expect(name).not.toMatch(USAGE_REPORTING);
  });
});

// internal-ui code-generation Step 45 (W23 step 4; US10.4, AC10.4.2; BR1.5; S13): the route
// inventory. Every page under `app/internal/` and every route under `app/internal/api/` is listed
// with its path parameters and query fields; the test fails if any of them takes a family session
// ID, a file ID, a case or job ID, or a free-text search over family data. It runs on every merge.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { SIGN_IN_REASON_FIELD } from "@/contracts/shared/auth/signInReasons";

const ROOT = process.cwd();

/** One page or route with what it takes from the address. */
interface Entry {
  readonly kind: "page" | "route";
  readonly path: string;
  readonly params: readonly string[];
  readonly query: readonly string[];
  /** Path parameter patterns from the API description (for routes). */
  readonly patterns: readonly string[];
}

/** Names that would look up a family's case or search family data (BR1.5). */
const FORBIDDEN_NAME =
  /session|file|case|job|report|finding|search|keyword|^q$|^query$|^text$|^term$|^name$|^phone|^email/i;
/** ID prefixes of the family-side kinds (contracts ID_KINDS, session-scoped). */
const FAMILY_PREFIXES = ["ses_", "fil_", "pag_", "cas_", "lin_", "job_", "fnd_", "rep_", "doc_"];

/**
 * Named exemptions, each with its reason. `/auth/callback` takes the identity provider's own answer
 * (`code`, `state`, `iss`, `error`), bounded by size, never a family value.
 */
const EXEMPT = new Map([["/internal/api/auth/callback", "identity provider callback"]]);

/** The problems of an inventory: each entry that takes a forbidden parameter or field. */
function inventoryProblems(entries: readonly Entry[]): string[] {
  const problems: string[] = [];
  for (const e of entries) {
    if (EXEMPT.has(e.path)) continue;
    for (const p of e.params) {
      if (FORBIDDEN_NAME.test(p)) problems.push(`${e.path} takes path parameter ${p}`);
    }
    for (const q of e.query) {
      if (FORBIDDEN_NAME.test(q)) problems.push(`${e.path} takes query field ${q}`);
    }
    for (const pattern of e.patterns) {
      const prefix = FAMILY_PREFIXES.find((f) => pattern.includes(`^${f}`));
      if (prefix) problems.push(`${e.path} takes a ${prefix} ID`);
    }
  }
  return problems;
}

const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });

/** The address of a page or route file: route groups dropped, `[x]` as `{x}`, `[...x]` as `{...x}`. */
function addressOf(file: string): { address: string; params: string[] } {
  const rel = path.relative(path.join(ROOT, "app"), path.dirname(file)).split(path.sep);
  const params: string[] = [];
  const parts = rel
    .filter((s) => !/^\(.*\)$/.test(s))
    .map((s) => {
      const m = /^\[(\.\.\.)?(\w+)\]$/.exec(s);
      if (!m) return s;
      params.push(m[2]!);
      return `{${m[1] ?? ""}${m[2]}}`;
    });
  return { address: `/${parts.join("/")}`, params };
}

/** The query fields a page reads from `searchParams`. */
function pageQuery(source: string): string[] {
  const fields = new Set<string>();
  for (const m of source.matchAll(/\{\s*([\w\s,]+)\s*\}\s*=\s*await searchParams/g)) {
    for (const f of m[1]!.split(",")) fields.add(f.trim());
  }
  for (const m of source.matchAll(/\bquery\.(\w+)/g)) fields.add(m[1]!);
  if (source.includes("query[SIGN_IN_REASON_FIELD]")) fields.add(SIGN_IN_REASON_FIELD);
  return [...fields].filter(Boolean);
}

/** The keys of every `…Query` schema in the C2 handler modules (a superset per route). */
function handlerQueryFields(): string[] {
  const fields = new Set<string>();
  for (const file of [
    "units/rules-access/routes/handlers.ts",
    "units/test-set-quality/routes/handlers.ts",
  ]) {
    const source = readFileSync(path.join(ROOT, file), "utf8");
    for (const m of source.matchAll(/const \w*Query = [^\n]*\n([\s\S]*?)\n\}\)/g)) {
      for (const k of m[1]!.matchAll(/^\s{2}(\w+):/gm)) fields.add(k[1]!);
    }
    for (const m of source.matchAll(/const \w*Query = z\.strictObject\(\{([^}\n]*)\}\)/g)) {
      for (const k of m[1]!.matchAll(/(\w+):/g)) fields.add(k[1]!);
    }
  }
  return [...fields];
}

interface ApiParameter {
  readonly name: string;
  readonly in: string;
  readonly schema?: { readonly pattern?: string };
}

function apiParameters(): Map<string, ApiParameter[]> {
  const doc = JSON.parse(readFileSync(path.join(ROOT, "openapi/internal-api.json"), "utf8")) as {
    paths: Record<string, Record<string, { parameters?: ({ $ref?: string } & ApiParameter)[] }>>;
    components?: { parameters?: Record<string, ApiParameter> };
  };
  const out = new Map<string, ApiParameter[]>();
  for (const [p, ops] of Object.entries(doc.paths)) {
    const list: ApiParameter[] = [];
    for (const op of Object.values(ops)) {
      for (const raw of op?.parameters ?? []) {
        const ref = raw.$ref?.split("/").pop();
        list.push(ref ? doc.components!.parameters![ref]! : raw);
      }
    }
    out.set(`/internal/api${p}`, list);
  }
  return out;
}

/** The whole inventory of `app/internal/`. */
function inventory(): Entry[] {
  const api = apiParameters();
  const routeQuery = handlerQueryFields();
  return walk(path.join(ROOT, "app/internal")).flatMap((file): Entry[] => {
    const base = path.basename(file);
    if (base !== "page.tsx" && base !== "route.ts") return [];
    const { address, params } = addressOf(file);
    if (base === "page.tsx") {
      return [
        {
          kind: "page",
          path: address,
          params,
          query: pageQuery(readFileSync(file, "utf8")),
          patterns: [],
        },
      ];
    }
    const described = api.get(address.replace(/\{\.\.\.(\w+)\}/, "{$1}")) ?? [];
    return [
      {
        kind: "route",
        path: address,
        params,
        query: [
          ...new Set([
            ...routeQuery,
            ...described.filter((d) => d.in === "query").map((d) => d.name),
          ]),
        ],
        patterns: described.map((d) => d.schema?.pattern ?? "").filter(Boolean),
      },
    ];
  });
}

describe("the internal route inventory (AC10.4.2)", () => {
  const entries = inventory();

  it("lists every page and every C2 route", () => {
    const pages = entries.filter((e) => e.kind === "page");
    const routes = entries.filter((e) => e.kind === "route");
    expect(pages.length).toBeGreaterThanOrEqual(34);
    expect(routes.length).toBe(52);
    expect(pages.map((p) => p.path)).toContain("/internal/support");
  });

  it("finds the query fields the pages read", () => {
    const signIn = entries.find((e) => e.path === "/internal/sign-in")!;
    expect([...signIn.query].sort()).toEqual(["reason", "returnTo"].sort());
    expect(entries.find((e) => e.path === "/internal/rules/reference-items")!.query).toEqual([
      "list",
    ]);
    const routes = entries.find((e) => e.path === "/internal/api/test-bills")!;
    expect(routes.query).toEqual(expect.arrayContaining(["after", "limit", "state", "ownLabel"]));
  });

  it("takes no family session, file, case or job ID and no free-text search anywhere", () => {
    expect(inventoryProblems(entries)).toEqual([]);
  });

  it("S13: fails on a new page that takes ?sessionId=, a file path parameter or a search", () => {
    expect(
      inventoryProblems([
        { kind: "page", path: "/internal/x", params: [], query: ["sessionId"], patterns: [] },
        { kind: "page", path: "/internal/y/{fileId}", params: ["fileId"], query: [], patterns: [] },
        { kind: "route", path: "/internal/api/z", params: [], query: ["search"], patterns: [] },
        {
          kind: "route",
          path: "/internal/api/w/{id}",
          params: ["id"],
          query: [],
          patterns: ["^cas_[A-Za-z0-9_-]{22}$"],
        },
      ]),
    ).toEqual([
      "/internal/x takes query field sessionId",
      "/internal/y/{fileId} takes path parameter fileId",
      "/internal/api/z takes query field search",
      "/internal/api/w/{id} takes a cas_ ID",
    ]);
  });

  it("names its one exemption with a reason", () => {
    expect([...EXEMPT.keys()]).toEqual(["/internal/api/auth/callback"]);
    expect(entries.some((e) => e.path === "/internal/api/auth/callback")).toBe(true);
  });
});

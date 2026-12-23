/**
 * @jest-environment node
 */
// The hourly header check (internal-ui code-generation Step 51), against a local fake server on
// 127.0.0.1 that answers the sign-in page as each fixture says: a pass, each failure, the repeat
// after 60 s on a fake clock, and not run. The page is made up; no real host is called.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  BASELINE_POLICY,
  base64Of,
  buildInternalPolicy,
  ROBOTS_HEADER_VALUE,
} from "@/units/internal-ui/policy/buildInternalPolicy";
import {
  BETWEEN_LOADS_MS,
  CHECKED_PATH,
  REPEAT_AFTER_MS,
  checkEnvironment,
  exitCodeOf,
  logLines,
  noHostCacheHit,
  runHeaderCheck,
  type CheckDeps,
} from "@/scripts/internal-ui/header-check";

/** How the fake server answers one load. */
interface Fixture {
  status?: number;
  policies?: (nonce: string) => string[];
  scripts?: (nonce: string) => string[];
  sameNonce?: boolean;
  extra?: Record<string, string>;
  cacheControl?: string;
  robots?: string | null;
}

/** A made-up 16-byte nonce, as the proxy makes one. */
const freshNonce = () => base64Of(crypto.getRandomValues(new Uint8Array(16)));

const goodPolicies = (nonce: string) => [buildInternalPolicy(nonce), BASELINE_POLICY];
const goodScripts = (nonce: string) => [
  `<script nonce="${nonce}" src="/_next/a.js"></script>`,
  `<script nonce="${nonce}">self.__x=1</script>`,
];

let server: Server;
let base: string;
let fixtures: Fixture[] = [];
let loads = 0;
const FIXED_NONCE = freshNonce();

beforeAll(async () => {
  server = createServer((req, res) => {
    if (req.url !== CHECKED_PATH) {
      res.writeHead(404).end();
      return;
    }
    const f = fixtures[Math.min(loads, fixtures.length - 1)] ?? {};
    loads += 1;
    const nonce = f.sameNonce ? FIXED_NONCE : freshNonce();
    const headers: [string, string][] = [];
    for (const p of (f.policies ?? goodPolicies)(nonce))
      headers.push(["Content-Security-Policy", p]);
    headers.push(["Cache-Control", f.cacheControl ?? "private, no-cache, no-store, max-age=0"]);
    if (f.robots !== null) headers.push(["X-Robots-Tag", f.robots ?? ROBOTS_HEADER_VALUE]);
    for (const [k, v] of Object.entries(f.extra ?? {})) headers.push([k, v]);
    res.writeHead(
      f.status ?? 200,
      headers.flatMap(([k, v]) => [k, v]),
    );
    res.end(
      `<!doctype html><html><head>${(f.scripts ?? goodScripts)(nonce).join("")}</head></html>`,
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** A fake clock: sleeps return at once and are recorded. */
function fakeDeps(): CheckDeps & { slept: number[] } {
  const slept: number[] = [];
  return {
    slept,
    fetch,
    sleep: async (ms) => {
      slept.push(ms);
    },
    now: () => new Date("2026-12-23T00:00:00Z"),
  };
}

/** Every load answers `fixture`. */
function always(fixture: Fixture) {
  fixtures = [fixture];
  loads = 0;
}

describe("a deployed sign-in page that keeps every rule", () => {
  it("passes on one pair, with the loads a few seconds apart", async () => {
    always({});
    const deps = fakeDeps();
    await expect(checkEnvironment(base, deps)).resolves.toEqual({
      result: "passed",
      attempts: 1,
      reasons: [],
    });
    expect(loads).toBe(2);
    expect(deps.slept).toEqual([BETWEEN_LOADS_MS]);
  });

  it("passes with the internal policy alone (no baseline header)", async () => {
    always({ policies: (n) => [buildInternalPolicy(n)] });
    expect((await checkEnvironment(base, fakeDeps())).result).toBe("passed");
  });
});

describe("each failure fails after the one repeat", () => {
  const cases: [string, Fixture, RegExp][] = [
    ["no policy header", { policies: () => [] }, /expected one internal policy, found 0/],
    [
      "a second policy other than the baseline",
      { policies: (n) => [buildInternalPolicy(n), "default-src *"] },
      /unexpected policy header/,
    ],
    [
      "a script without the nonce",
      { scripts: (n) => [`<script nonce="${n}"></script>`, "<script></script>"] },
      /1 of 2 scripts carry no nonce/,
    ],
    ["the same nonce on both loads", { sameNonce: true }, /the nonce did not change/],
    ["a prebuilt-page cache header", { extra: { "x-nextjs-cache": "HIT" } }, /x-nextjs-cache/],
    ["an age header", { extra: { Age: "12" } }, /carries age/],
    [
      "a host cache-status showing a hit",
      { extra: { "x-vercel-cache": "HIT" } },
      /x-vercel-cache showing a hit/,
    ],
    ["no no-store", { cacheControl: "public, max-age=60" }, /no no-store/],
    ["no noindex", { robots: null }, /not noindex, nofollow/],
    ["a page that is not answered", { status: 503 }, /answered 503/],
  ];

  it.each(cases)("%s", async (_what, fixture, reason) => {
    always(fixture);
    const deps = fakeDeps();
    const result = await checkEnvironment(base, deps);
    expect(result.result).toBe("failed");
    expect(result.attempts).toBe(2);
    expect(result.reasons.join("\n")).toMatch(reason);
    // The repeat waits 60 s on the clock, and no reason prints a nonce.
    expect(deps.slept).toContain(REPEAT_AFTER_MS);
    expect(result.reasons.join("\n")).not.toMatch(/[A-Za-z0-9+/]{22}==/);
  });
});

describe("the repeat after 60 s", () => {
  it("passes when the repeated pair passes, after waiting 60 s on the fake clock", async () => {
    fixtures = [{ sameNonce: true }, { sameNonce: true }, {}, {}];
    loads = 0;
    const deps = fakeDeps();
    await expect(checkEnvironment(base, deps)).resolves.toEqual({
      result: "passed",
      attempts: 2,
      reasons: [],
    });
    expect(deps.slept).toEqual([BETWEEN_LOADS_MS, REPEAT_AFTER_MS, BETWEEN_LOADS_MS]);
    expect(loads).toBe(4);
  });

  it("does not repeat a passing pair", async () => {
    always({});
    const deps = fakeDeps();
    await checkEnvironment(base, deps);
    expect(deps.slept).not.toContain(REPEAT_AFTER_MS);
  });
});

describe("not run and bad addresses", () => {
  it("is not run when the variable is unset or empty, with no load", async () => {
    always({});
    expect(await checkEnvironment(undefined, fakeDeps())).toEqual({
      result: "not-run",
      attempts: 0,
      reasons: ["the address variable is not set"],
    });
    expect((await checkEnvironment("  ", fakeDeps())).result).toBe("not-run");
    expect(loads).toBe(0);
  });

  it("fails an address that is not a URL or not https", async () => {
    expect((await checkEnvironment("not a url", fakeDeps())).reasons).toEqual([
      "the address is not a URL",
    ]);
    expect((await checkEnvironment("http://staging.example.invalid", fakeDeps())).reasons).toEqual([
      "the address is not https",
    ]);
  });

  it("fails when the host cannot be reached", async () => {
    const deps = {
      ...fakeDeps(),
      fetch: (async () => Promise.reject(new Error("refused"))) as typeof fetch,
    };
    const result = await checkEnvironment(base, deps);
    expect(result.result).toBe("failed");
    expect(result.reasons).toEqual(["the page could not be loaded: refused"]);
  });
});

describe("the result file, the log and the exit code", () => {
  it("writes passed, failed or not-run per environment", async () => {
    always({});
    const file = await runHeaderCheck({ STAGING_URL: base }, fakeDeps());
    expect(file).toEqual({
      schemaVersion: 1,
      checkedAt: "2026-12-23T00:00:00.000Z",
      environments: {
        staging: { result: "passed", attempts: 1, reasons: [] },
        production: {
          result: "not-run",
          attempts: 0,
          reasons: ["the address variable is not set"],
        },
      },
    });
    expect(exitCodeOf(file)).toBe(0);
    expect(logLines(file)).toEqual([
      "staging: passed (1 pair(s))",
      "::notice::production: not run (PRODUCTION_URL is not set)",
    ]);
  });

  it("exits 1 and logs an error per reason when an environment failed", async () => {
    always({ robots: null });
    const file = await runHeaderCheck({ STAGING_URL: base, PRODUCTION_URL: base }, fakeDeps());
    expect(file.environments.production.result).toBe("failed");
    expect(exitCodeOf(file)).toBe(1);
    expect(logLines(file).filter((l) => l.startsWith("::error::")).length).toBeGreaterThanOrEqual(
      2,
    );
  });

  it("is not a failure of the run when nothing is set (before hosting)", async () => {
    const file = await runHeaderCheck({}, fakeDeps());
    expect(Object.values(file.environments).map((e) => e.result)).toEqual(["not-run", "not-run"]);
    expect(exitCodeOf(file)).toBe(0);
  });
});

describe("noHostCacheHit", () => {
  it("passes a miss and fails a hit in any of the known cache headers", () => {
    expect(noHostCacheHit({ "cf-cache-status": ["DYNAMIC"] })).toEqual({ pass: true });
    expect(noHostCacheHit({ "cache-status": ['"edge"; hit'] }).pass).toBe(false);
    expect(noHostCacheHit({ "x-cache": ["Hit from cloudfront"] }).pass).toBe(false);
    expect(noHostCacheHit({ "x-cache": ["Miss from cloudfront"] }).pass).toBe(true);
  });
});

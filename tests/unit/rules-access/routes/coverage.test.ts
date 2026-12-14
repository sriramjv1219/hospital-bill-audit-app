// Step 19 (API layer, Bolt 12): every route file under app/internal/api exports only handlers built
// with the internal boundary, one file per built C2 path; every built route is documented in the C2
// table with the same methods; and the wrapper itself refuses by default. Synthetic data only.
import { readdirSync } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { fail, ok } from "@/contracts/server/errors/result";
import { INTERNAL_PATHS } from "@/scripts/openapi/internalPaths";
import {
  clientAddressOf,
  internalBoundary,
  isInternalBoundaryHandler,
} from "@/units/rules-access/routes/boundary";
import { readCookie } from "@/units/rules-access/routes/cookies";
import { INTERNAL_ROUTES as RULES_ACCESS_ROUTES } from "@/units/rules-access/routes/handlers";
import { TEST_SET_ROUTES } from "@/units/test-set-quality/routes/handlers";
import { body, Browser, routeEnv, SITE, STAFF, type RouteEnv } from "./routeHarness";

/** Every built C2 route: rules-access's and, from Bolt 24, test-set-quality's (code-generation Step 22). */
const INTERNAL_ROUTES = { ...RULES_ACCESS_ROUTES, ...TEST_SET_ROUTES };

const APP_INTERNAL_API = path.resolve(__dirname, "../../../../app/internal/api");
const HTTP_METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"];

function routeFiles(): string[] {
  return readdirSync(APP_INTERNAL_API, { recursive: true })
    .map(String)
    .filter((file) => path.basename(file) === "route.ts")
    .map((file) => path.join(APP_INTERNAL_API, file));
}

/** The OpenAPI path of a route file: `[checkId]` folders are `{checkId}` path parameters. */
const apiPathOf = (file: string) =>
  `/${path
    .dirname(path.relative(APP_INTERNAL_API, file))
    .split(path.sep)
    .map((segment) => segment.replace(/^\[(\w+)\]$/, "{$1}"))
    .join("/")}`;

describe("internal route coverage", () => {
  it("has one route file per built C2 path, exporting exactly its methods, each wrapped", () => {
    const files = routeFiles();
    expect(files.map(apiPathOf).sort()).toEqual(Object.keys(INTERNAL_ROUTES).sort());
    for (const file of files) {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const exported = require(file) as Record<string, unknown>;
      const methods = Object.keys(INTERNAL_ROUTES[apiPathOf(file)]);
      expect(Object.keys(exported).sort()).toEqual(methods.sort());
      for (const [name, handler] of Object.entries(exported)) {
        expect(HTTP_METHODS).toContain(name);
        expect(isInternalBoundaryHandler(handler)).toBe(true);
      }
    }
  });

  it("documents every built route in the C2 table with the same methods; public only for sign-in and health", () => {
    for (const [apiPath, methods] of Object.entries(INTERNAL_ROUTES)) {
      expect(Object.keys(INTERNAL_PATHS[apiPath] ?? {}).sort()).toEqual(
        Object.keys(methods).sort(),
      );
    }
    const publicPaths = Object.entries(INTERNAL_PATHS)
      .filter(([, methods]) => Object.values(methods).some((r) => r.public))
      .map(([p]) => p)
      .sort();
    expect(publicPaths).toEqual([
      "/auth/callback",
      "/auth/sign-in",
      "/auth/sign-out",
      "/health",
      "/test-set/health",
    ]);
    for (const apiPath of Object.keys(INTERNAL_PATHS)) {
      expect(apiPath).not.toMatch(/\{(staffId|accountId|subject)\}/);
    }
  });
});

describe("the internal boundary", () => {
  let env: RouteEnv;
  beforeEach(async () => {
    env = await routeEnv();
  });
  afterEach(async () => {
    await env.cleanup();
  });

  const signedInRequest = async (method = "GET") => {
    const browser = new Browser();
    await browser.signIn(env.provider, STAFF.ops);
    return new Request(`${SITE}/internal/api/x`, {
      method,
      headers: { Cookie: browser.cookieHeader() ?? "", Origin: SITE },
    });
  };
  const noInput = z.strictObject({ query: z.strictObject({}), body: z.undefined() });

  it("refuses a session route that names no role, even for ops (deny by default)", async () => {
    const called = jest.fn(async () => ok({ status: 200 }));
    for (const spec of [
      { access: "session" as const },
      { access: "session" as const, roles: [] },
      { access: "session" as const, authorizeInCall: true },
    ]) {
      const handler = internalBoundary(
        { changesState: false, rateLimit: "none", input: noInput, ...spec },
        called,
      );
      const answer = await handler(await signedInRequest());
      expect(answer.status).toBe(403);
      expect(await body(answer)).toMatchObject({ code: "ROLE_DENIED" });
    }
    expect(called).not.toHaveBeenCalled();
  });

  it("turns a thrown fault into 500 INTERNAL without its message, and keeps the unit's reason out", async () => {
    const thrower = internalBoundary(
      { changesState: false, access: "public", rateLimit: "none", input: noInput },
      async () => {
        throw new Error("synthetic secret detail");
      },
    );
    const answer = await thrower(new Request(`${SITE}/internal/api/x`));
    expect(answer.status).toBe(500);
    expect(JSON.stringify(await body(answer))).not.toContain("synthetic secret detail");
    const reasoned = internalBoundary(
      { changesState: false, access: "public", rateLimit: "none", input: noInput },
      async () => fail("NOT_FOUND", "synthetic internal reason"),
    );
    const refused = await reasoned(new Request(`${SITE}/internal/api/x`));
    expect(refused.status).toBe(404);
    expect(JSON.stringify(await body(refused))).not.toContain("synthetic internal reason");
  });

  it("refuses a body that is not JSON or over 64 KiB with 422", async () => {
    const handler = internalBoundary(
      {
        changesState: true,
        access: "public",
        rateLimit: "none",
        body: "json",
        input: z.strictObject({ query: z.strictObject({}), body: z.unknown() }),
      },
      async () => ok({ status: 204 }),
    );
    for (const payload of ["{not json", JSON.stringify({ a: "x".repeat(70_000) })]) {
      const answer = await handler(
        new Request(`${SITE}/internal/api/x`, {
          method: "POST",
          headers: { Origin: SITE, "Content-Type": "application/json" },
          body: payload,
        }),
      );
      expect(answer.status).toBe(422);
    }
  });
});

describe("cookie and address helpers", () => {
  it("reads only the named cookie, the first occurrence, and nothing too long", () => {
    expect(readCookie("a=1; hbc_staff=v1; hbc_staff=v2", "hbc_staff")).toBe("v1");
    expect(readCookie("hbc_session=x", "hbc_staff")).toBeUndefined();
    expect(readCookie(`hbc_staff=${"x".repeat(3000)}`, "hbc_staff")).toBeUndefined();
    expect(readCookie("hbc_staff=", "hbc_staff")).toBeUndefined();
    expect(readCookie(null, "hbc_staff")).toBeUndefined();
  });

  it("takes the first address of the configured header only, else one shared bucket", () => {
    const headers = new Headers({ "x-real-ip": "198.51.100.7, 10.0.0.1", "x-other": "1.2.3.4" });
    expect(clientAddressOf(headers, "x-real-ip")).toBe("198.51.100.7");
    expect(clientAddressOf(headers, undefined)).toBe("unknown");
    expect(clientAddressOf(headers, "x-missing")).toBe("unknown");
    expect(clientAddressOf(new Headers({ "x-real-ip": "x".repeat(65) }), "x-real-ip")).toBe(
      "unknown",
    );
  });
});

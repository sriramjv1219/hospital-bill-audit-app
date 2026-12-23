// Change note CN-IU9 (internal-ui security-design section 3; review R-14): every handler built with
// `internalBoundary` carries its role list as a frozen, non-enumerable, read-only property, so a test
// can compare it with the documented `x-roles` without calling the handler. Synthetic data only.
import { z } from "zod";
import { ok } from "@/contracts/server/errors/result";
import {
  INTERNAL_BOUNDARY_ROLES,
  internalBoundary,
  internalBoundaryRoles,
} from "@/units/rules-access/routes/boundary";

const input = z.strictObject({ query: z.strictObject({}), body: z.undefined() });
const build = (roles?: readonly ("ops" | "domain-admin" | "support")[], access = "session") =>
  internalBoundary(
    {
      changesState: false,
      access: access as "session" | "public",
      ...(roles ? { roles } : {}),
      rateLimit: "none",
      input,
    },
    async () => ok({ status: 204 }),
  );

describe("internalBoundaryRoles (CN-IU9)", () => {
  it("answers the spec's roles in order", () => {
    expect(internalBoundaryRoles(build(["ops", "domain-admin"]))).toEqual(["ops", "domain-admin"]);
  });

  it("answers an empty list for a public route and a route with no roles", () => {
    expect(internalBoundaryRoles(build(undefined, "public"))).toEqual([]);
    expect(internalBoundaryRoles(build())).toEqual([]);
  });

  it("keeps the list frozen", () => {
    const roles = internalBoundaryRoles(build(["ops"]));
    expect(Object.isFrozen(roles)).toBe(true);
    expect(() => (roles as string[]).push("support")).toThrow(TypeError);
  });

  it("copies the spec's list, so a later change to it never reaches the handler", () => {
    const list: ("ops" | "domain-admin" | "support")[] = ["ops"];
    const handler = build(list);
    list.push("support");
    expect(internalBoundaryRoles(handler)).toEqual(["ops"]);
  });

  it("is not enumerable", () => {
    const handler = build(["ops"]);
    expect(Object.getOwnPropertySymbols(handler)).toContain(INTERNAL_BOUNDARY_ROLES);
    const descriptor = Object.getOwnPropertyDescriptor(handler, INTERNAL_BOUNDARY_ROLES);
    expect(descriptor?.enumerable).toBe(false);
    expect(Object.keys(handler)).toEqual([]);
    expect({ ...handler }).toEqual({});
  });

  it("is not settable or deletable", () => {
    const handler = build(["ops"]) as unknown as Record<symbol, unknown>;
    const descriptor = Object.getOwnPropertyDescriptor(handler, INTERNAL_BOUNDARY_ROLES);
    expect(descriptor?.writable).toBe(false);
    expect(descriptor?.configurable).toBe(false);
    expect(() => {
      "use strict";
      handler[INTERNAL_BOUNDARY_ROLES] = ["support"];
    }).toThrow(TypeError);
    expect(() => delete handler[INTERNAL_BOUNDARY_ROLES]).toThrow(TypeError);
    expect(internalBoundaryRoles(handler)).toEqual(["ops"]);
  });

  it("answers undefined for anything not built by the boundary", () => {
    expect(internalBoundaryRoles(async () => new Response(null))).toBeUndefined();
    expect(internalBoundaryRoles(undefined)).toBeUndefined();
    expect(internalBoundaryRoles({ [INTERNAL_BOUNDARY_ROLES]: ["ops"] })).toBeUndefined();
  });

  it("uses a registered symbol, so the key is the same across module copies", () => {
    expect(INTERNAL_BOUNDARY_ROLES).toBe(Symbol.for("hbc.routes.internal-boundary-roles"));
  });
});

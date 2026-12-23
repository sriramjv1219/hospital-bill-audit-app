// internal-ui test (a) (security-design section 3; NFR7.2; CN-IU9): every built C2 handler lets
// through exactly the roles its operation documents as `x-roles` in openapi/internal-api.json. A
// public operation documents none and its handler carries an empty list.
import { readFileSync } from "node:fs";
import path from "node:path";
import { internalBoundaryRoles } from "@/units/rules-access/routes/boundary";
import { INTERNAL_ROUTES } from "@/units/rules-access/routes/handlers";
import { TEST_SET_ROUTES } from "@/units/test-set-quality/routes/handlers";

interface Operation {
  readonly "x-roles"?: readonly string[];
}
const document = JSON.parse(
  readFileSync(path.join(process.cwd(), "openapi/internal-api.json"), "utf8"),
) as { paths: Record<string, Record<string, Operation>> };

const handlers = Object.entries({ ...INTERNAL_ROUTES, ...TEST_SET_ROUTES }).flatMap(
  ([apiPath, methods]) =>
    Object.entries(methods).map(([method, handler]) => ({ apiPath, method, handler })),
);

describe("test (a): handler roles equal the documented x-roles", () => {
  it("walks at least the 51 built operations", () => {
    expect(handlers.length).toBeGreaterThanOrEqual(51);
  });

  it.each(handlers.map((h) => [`${h.method} ${h.apiPath}`, h] as const))(
    "%s",
    (_name, { apiPath, method, handler }) => {
      const operation = document.paths[apiPath]?.[method.toLowerCase()];
      expect(operation).toBeDefined();
      const roles = internalBoundaryRoles(handler);
      expect(roles).toBeDefined();
      expect([...(roles ?? [])].sort()).toEqual([...(operation?.["x-roles"] ?? [])].sort());
    },
  );

  it("every documented operation has a built handler", () => {
    const built = new Set(handlers.map((h) => `${h.method} ${h.apiPath}`));
    const documented = Object.entries(document.paths).flatMap(([apiPath, methods]) =>
      Object.keys(methods).map((method) => `${method.toUpperCase()} ${apiPath}`),
    );
    expect(documented.filter((op) => !built.has(op))).toEqual([]);
  });
});

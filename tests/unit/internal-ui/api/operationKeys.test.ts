// internal-ui code-generation Step 17: the operation keys the client accepts equal the operations
// of openapi/internal-api.json, so a call can name only a documented operation.
import { readFileSync } from "node:fs";
import path from "node:path";
import { isOperationKey, OPERATION_KEYS } from "@/units/internal-ui/api/operationKeys";

const document = JSON.parse(
  readFileSync(path.join(process.cwd(), "openapi/internal-api.json"), "utf8"),
) as { paths: Record<string, Record<string, unknown>> };
const documented = Object.entries(document.paths).flatMap(([p, methods]) =>
  Object.keys(methods).map((m) => `${m.toUpperCase()} ${p}`),
);

describe("OPERATION_KEYS", () => {
  it("equals the documented operations", () => {
    expect([...OPERATION_KEYS].sort()).toEqual([...documented].sort());
  });

  it("has no duplicates", () => {
    expect(new Set(OPERATION_KEYS).size).toBe(OPERATION_KEYS.length);
  });

  it("recognises only listed keys", () => {
    expect(isOperationKey("GET /rules/checks")).toBe(true);
    expect(isOperationKey("GET /rules/nope")).toBe(false);
    expect(isOperationKey("get /rules/checks")).toBe(false);
    expect(isOperationKey("https://example.test/x")).toBe(false);
  });
});

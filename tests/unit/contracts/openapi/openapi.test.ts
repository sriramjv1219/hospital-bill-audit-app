// The generated OpenAPI documents (TS-2; plan Step 13): deterministic, complete against
// contract-summary.md, consistent with the error registry, and matching what is committed.
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ERROR_REGISTRY } from "@/contracts/server/errors/registry";
import { FAMILY_API, type FamilyRoute } from "@/contracts/standins/familyApi";
import { differingDocuments, main, OPENAPI_DIR, writeDocuments } from "@/scripts/generate-openapi";
import {
  buildDocuments,
  buildFamilyApi,
  buildInternalApi,
  C1_ERROR_CODES,
  operationId,
} from "@/scripts/openapi/build";
import { resolveServerOnly } from "@/scripts/lib/server-only-resolve.mjs";

const CONTRACT = path.resolve(
  __dirname,
  "../../../../aidlc/spaces/default/intents/261026-bill-audit-baseline/inception/contract-design/contract-summary.md",
);

/** The paths listed under `paths:` in one contract section's YAML block. */
async function contractPaths(from: string, to: string): Promise<string[]> {
  const text = await readFile(CONTRACT, "utf8");
  const section = text.slice(text.indexOf(from), text.indexOf(to));
  const paths = section.slice(section.indexOf("\npaths:"));
  return [...paths.matchAll(/^ {2}(\/[^:\s]+):\s*$/gm)].map((m) => m[1]);
}

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const quiet = { log: () => undefined, error: () => undefined };

describe("OpenAPI generation", () => {
  it("is deterministic", () => {
    expect(buildDocuments()).toEqual(buildDocuments());
  });

  it("documents every C1 path in contract-summary.md, and nothing else", async () => {
    const expected = await contractPaths("## C1 Family", "## C2 Internal");
    // 33 since session-privacy Step 26 added /beta-consent (CN-SP7).
    expect(expected.length).toBe(33);
    expect(Object.keys(buildFamilyApi().paths as Json).sort()).toEqual(expected.sort());
  });

  it("documents every C2 path in contract-summary.md, and nothing else", async () => {
    const expected = await contractPaths("## C2 Internal", "## C3 Bill-reader");
    expect(expected.length).toBeGreaterThanOrEqual(18);
    expect(Object.keys(buildInternalApi().paths as Json).sort()).toEqual(expected.sort());
  });

  it("gives every operation the Error schema for its error responses", () => {
    for (const doc of [buildFamilyApi(), buildInternalApi()] as Json[]) {
      expect(doc.openapi).toBe("3.1.0");
      for (const item of Object.values(doc.paths as Json)) {
        for (const operation of Object.values(item as Json) as Json[]) {
          const statuses = Object.keys(operation.responses);
          // A navigation route that redirects every failure (CN-IU11) documents a 303 instead.
          expect(statuses.includes("500") || statuses.includes("303")).toBe(true);
          for (const status of statuses.filter((s) => Number(s) >= 400)) {
            expect(operation.responses[status].content["application/json"].schema).toEqual({
              $ref: "#/components/schemas/Error",
            });
          }
        }
      }
    }
  });

  it("lists in the C1 Error schema every browser code a family route can return", () => {
    const doc = buildFamilyApi() as Json;
    const errorEnum: string[] = doc.components.schemas.Error.properties.code.enum;
    expect(errorEnum).toEqual([...C1_ERROR_CODES]);
    for (const methods of Object.values(FAMILY_API)) {
      for (const route of Object.values(methods as Record<string, FamilyRoute>)) {
        for (const code of route.doc.errors) {
          const browser = (ERROR_REGISTRY[code] as { browserCode?: string }).browserCode;
          expect(errorEnum).toContain(browser);
        }
      }
    }
  });

  it("documents the session cookie, the public session start and the upload details", () => {
    const doc = buildFamilyApi() as Json;
    expect(doc.components.securitySchemes.sessionCookie).toMatchObject({
      in: "cookie",
      name: "hbc_session",
    });
    expect(doc.paths["/session"].post.security).toEqual([]);
    const complete = doc.paths["/uploads/{fileId}/complete"].post;
    expect(complete.responses["422"].description).toContain("LIMIT_PAGES");
    const announce = doc.paths["/uploads"].post;
    expect(announce.responses["409"].description).toBe(
      "ALREADY_UPLOADED or BILL_STAGE_REQUIRED or LIMIT_FILES or LIMIT_FILE_SIZE",
    );
    expect(announce.requestBody.content["application/json"].schema.additionalProperties).toBe(false);
    expect(doc.paths["/uploads/{fileId}"].head.responses["200"].headers["Upload-Offset"]).toBeDefined();
    // family-ui built /case and the other six thin routes in its plan Step 10 (CN-FU2).
    expect(doc.paths["/case"].get["x-skeleton"]).toBe("implemented");
    expect(doc.paths["/case"].put["x-skeleton"]).toBe("implemented");
  });

  it("names operations from their method and path", () => {
    expect(operationId("PATCH", "/uploads/{fileId}")).toBe("patchUploadsFileId");
    expect(operationId("POST", "/session/keep-alive")).toBe("postSessionKeepAlive");
  });

  it("matches the committed documents", async () => {
    expect(await differingDocuments(OPENAPI_DIR)).toEqual([]);
  });
});

describe("generate-openapi main", () => {
  let dir: string;
  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), "hbc-openapi-test-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("writes both documents, then --check passes", async () => {
    expect(await main([], quiet, dir)).toBe(0);
    expect(await main(["--check"], quiet, dir)).toBe(0);
  });

  it("fails --check when a committed document differs or is missing", async () => {
    await writeDocuments(dir);
    await writeFile(path.join(dir, "family-api.json"), "{}\n");
    const errors: string[] = [];
    const code = await main(["--check"], { log: () => undefined, error: (t) => errors.push(t) }, dir);
    expect(code).toBe(1);
    expect(errors.join("\n")).toContain("family-api.json");
    await rm(path.join(dir, "internal-api.json"));
    expect(await differingDocuments(dir)).toEqual(["family-api.json", "internal-api.json"]);
  });
});

describe("server-only resolution for scripts (NFR7.6)", () => {
  const next = (specifier: string) => ({ url: specifier });

  it("gives the empty marker only under the react-server condition", () => {
    expect(resolveServerOnly("server-only", { conditions: ["react-server", "node"] }, next)).toEqual({
      url: "next/dist/compiled/server-only/empty.js",
    });
    expect(resolveServerOnly("server-only", { conditions: ["node"] }, next)).toEqual({
      url: "next/dist/compiled/server-only/index.js",
    });
    expect(resolveServerOnly("server-only", {}, next).url).toMatch(/index\.js$/);
  });

  it("leaves every other specifier alone", () => {
    expect(resolveServerOnly("zod", { conditions: ["react-server"] }, next)).toEqual({ url: "zod" });
  });
});

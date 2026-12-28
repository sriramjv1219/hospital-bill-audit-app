// Builds the C1 and C2 OpenAPI 3.1 documents from the zod schemas (TS-2; security-design.md
// section 3). C1 comes from the family-ui stand-in's route table, so the document and the
// handlers cannot drift; C2 comes from the path list in internalPaths.ts. The output is
// deterministic: the same schemas always give byte-identical JSON.
import { z } from "zod";
import type { BrowserErrorCode, ErrorCode } from "@/contracts/types/errors";
import {
  ERROR_REGISTRY,
  httpStatusFor,
  type FlowPoint,
} from "@/contracts/server/errors/registry";
import { CHUNK_SIZE } from "@/contracts/server/schemas/operations";
import {
  FAMILY_API,
  NOT_BUILT_RESPONSE_SCHEMAS,
  type FamilyRoute,
  type RouteDoc,
} from "@/contracts/standins/familyApi";
import { INTERNAL_PATHS, type InternalRoute } from "./internalPaths";

type Json = Record<string, unknown>;

/** The error codes a family browser may receive (contract-summary.md, C1 Error). */
export const C1_ERROR_CODES: readonly BrowserErrorCode[] = [
  "SESSION_INVALID",
  "GATE_NOT_PASSED",
  "ORIGIN_REJECTED",
  "VALIDATION_FAILED",
  "LIMIT_FILES",
  "LIMIT_FILE_SIZE",
  "LIMIT_PAGES",
  "UPLOAD_OFFSET_MISMATCH",
  "CHECKSUM_MISMATCH",
  "PASSWORD_REQUIRED",
  "PASSWORD_WRONG",
  "JOB_RUNNING",
  "NOT_FOUND",
  "STORE_UNAVAILABLE",
  // The feedback routes' per-session limit (feedback-insights NFR7.5; CN-37), and the upload
  // routes' (document-intake NFR7.4).
  "RATE_LIMITED",
  // document-intake Group 1 (CN-DI2; code-generation Step 21).
  "BILL_STAGE_REQUIRED",
  "UNSUPPORTED_FORMAT",
  "ALREADY_UPLOADED",
  "FILE_DAMAGED",
  "REPLACEMENT_NOT_ONE_PAGE",
  // document-intake Group 3: the password route (CN-DI2; code-generation Step 48).
  "PASSWORD_ATTEMPTS_USED",
  // session-privacy: the answers lock once the first chunk is accepted (CN-SP5; Step 26).
  "ANSWERS_LOCKED",
  "INTERNAL",
];

/** The error codes a staff browser may receive (contract-summary.md, C2 Error). */
export const C2_ERROR_CODES: readonly BrowserErrorCode[] = [
  "NOT_SIGNED_IN",
  "ROLE_DENIED",
  "ORIGIN_REJECTED",
  "VALIDATION_FAILED",
  "MISSING_PROVENANCE",
  "NOT_APPROVED",
  "STEP_UP_REQUIRED",
  "LIBRARY_BUSY",
  "PROMOTION_GATE_FAILED",
  "SCHEMA_VERSION_UNKNOWN",
  "UNLISTED_FIELD",
  "NOT_FOUND",
  "RATE_LIMITED",
  "STORE_UNAVAILABLE",
  "INTERNAL",
];

/** JSON Schema for a zod schema, without the `$schema` key (OpenAPI 3.1 is 2020-12). */
export function jsonSchema(schema: z.ZodType, io: "input" | "output"): Json {
  const out = z.toJSONSchema(schema, { io, unrepresentable: "any" }) as Json;
  delete out.$schema;
  return out;
}

function errorSchema(codes: readonly BrowserErrorCode[]): Json {
  return {
    type: "object",
    required: ["code", "message"],
    additionalProperties: false,
    properties: {
      code: { type: "string", enum: [...codes] },
      message: {
        type: "string",
        description: "the text-catalogue entry for the code; never the unit's reason (CN-2)",
      },
      limit: { type: "integer", description: "present for LIMIT_* codes: the limit that was hit" },
    },
  };
}

/** Groups error codes by the HTTP status and browser code each reaches (BR1.6). */
export function errorResponses(codes: readonly ErrorCode[], point: FlowPoint = "default"): Json {
  const byStatus = new Map<number, Set<string>>();
  for (const code of codes) {
    const definition = ERROR_REGISTRY[code];
    const status = httpStatusFor(definition, point);
    if (status === undefined || !("browserCode" in definition)) continue;
    const set = byStatus.get(status) ?? new Set<string>();
    set.add(definition.browserCode);
    byStatus.set(status, set);
  }
  const responses: Json = {};
  for (const status of [...byStatus.keys()].sort((a, b) => a - b)) {
    responses[String(status)] = {
      description: [...byStatus.get(status)!].sort().join(" or "),
      content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } },
    };
  }
  return responses;
}

/** The codes every family route can return on top of its own (security-design.md section 2). */
function familyErrorCodes(doc: RouteDoc): ErrorCode[] {
  const codes: ErrorCode[] = ["VALIDATION_FAILED", "STORE_UNAVAILABLE", "INTERNAL"];
  if (doc.changesState) codes.push("ORIGIN_REJECTED");
  if (doc.security === "session") codes.push("SESSION_INVALID");
  if (doc.gates !== "none") codes.push("GATE_NOT_PASSED");
  return [...codes, ...doc.errors];
}

function pathParameters(params: z.ZodObject | undefined): Json[] {
  if (!params) return [];
  return Object.entries(params.shape).map(([name, schema]) => ({
    name,
    in: "path",
    required: true,
    schema: jsonSchema(schema as z.ZodType, "input"),
  }));
}

function queryParameters(query: z.ZodObject | undefined): Json[] {
  if (!query) return [];
  return Object.entries(query.shape).map(([name, schema]) => ({
    name,
    in: "query",
    required: false,
    schema: jsonSchema((schema as z.ZodOptional<z.ZodType>).unwrap(), "input"),
  }));
}

function requestBody(doc: RouteDoc): Json | undefined {
  if (doc.bodyType === "bytes") {
    return {
      required: true,
      description: `one chunk of at most ${CHUNK_SIZE} bytes (D-CD16)`,
      content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
    };
  }
  if (!doc.body) return undefined;
  return {
    required: doc.security === "session",
    content: { "application/json": { schema: jsonSchema(doc.body, "input") } },
  };
}

function successResponse(doc: RouteDoc, key: string): Json {
  const response: Json = { description: doc.success.description };
  const schema = doc.success.schema ?? NOT_BUILT_RESPONSE_SCHEMAS[key];
  if (schema) response.content = { "application/json": { schema: jsonSchema(schema, "output") } };
  if (doc.success.headers) {
    response.headers = Object.fromEntries(
      Object.entries(doc.success.headers).map(([name, description]) => [
        name,
        { description, schema: name === "Upload-Offset" ? { type: "integer", minimum: 0 } : { type: "string" } },
      ]),
    );
  }
  return response;
}

/** `PATCH /uploads/{fileId}` gives `patchUploadsFileId`. */
export function operationId(method: string, apiPath: string): string {
  const words = apiPath.split(/[/{}-]/).filter(Boolean);
  return method.toLowerCase() + words.map((w) => w[0].toUpperCase() + w.slice(1)).join("");
}

function familyOperation(apiPath: string, method: string, route: FamilyRoute): Json {
  const { doc } = route;
  const parameters = [
    ...pathParameters(doc.params),
    ...queryParameters(doc.query),
    ...Object.entries(doc.requestHeaders ?? {}).map(([name, description]) => ({
      name,
      in: "header",
      required: true,
      description,
      schema: { type: "integer", minimum: 0 },
    })),
  ];
  const point: FlowPoint = apiPath.endsWith("/complete") ? "complete" : "announce";
  const operation: Json = {
    summary: doc.summary,
    operationId: operationId(method, apiPath),
    "x-skeleton": doc.implemented ? "implemented" : "not-implemented (answers 500 INTERNAL)",
  };
  if (doc.security === "none") operation.security = [];
  if (parameters.length > 0) operation.parameters = parameters;
  const body = requestBody(doc);
  if (body) operation.requestBody = body;
  operation.responses = {
    [String(doc.success.status)]: successResponse(doc, `${method} ${apiPath}`),
    ...errorResponses(familyErrorCodes(doc), point),
  };
  return operation;
}

/** The C1 family API document (contract-summary.md, C1). */
export function buildFamilyApi(): Json {
  const paths: Json = {};
  for (const [apiPath, methods] of Object.entries(FAMILY_API)) {
    const item: Json = {};
    for (const [method, route] of Object.entries(methods as Record<string, FamilyRoute>)) {
      item[method.toLowerCase()] = familyOperation(apiPath, method, route);
    }
    paths[apiPath] = item;
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "Hospital Bill Check - family API",
      version: "1.0.0",
      description:
        "Generated from the zod schemas by scripts/generate-openapi.ts; do not edit by hand. Every response carries Cache-Control: no-store; state-changing routes check Origin (D-CD8).",
    },
    servers: [{ url: "/api" }],
    components: {
      securitySchemes: {
        sessionCookie: {
          type: "apiKey",
          in: "cookie",
          name: "hbc_session",
          description: "HttpOnly, Secure, SameSite=Lax; never in a URL (US7.9)",
        },
      },
      schemas: { Error: errorSchema(C1_ERROR_CODES) },
    },
    security: [{ sessionCookie: [] }],
    paths,
  };
}

function internalOperation(route: InternalRoute): Json {
  if (route.failureRedirect) return redirectingOperation(route, route.failureRedirect);
  const codes: ErrorCode[] = ["VALIDATION_FAILED", "STORE_UNAVAILABLE", "INTERNAL"];
  if (route.changesState) codes.push("ORIGIN_REJECTED");
  if (!route.public) codes.push("NOT_SIGNED_IN", "ROLE_DENIED");
  codes.push(...route.errors);
  const operation: Json = { summary: route.summary };
  if (route.public) operation.security = [];
  if (route.roles) operation["x-roles"] = [...route.roles];
  const parameters = [...pathParameters(route.params), ...queryParameters(route.query)];
  if (parameters.length > 0) operation.parameters = parameters;
  if (route.body) {
    operation.requestBody = {
      required: true,
      content: { "application/json": { schema: jsonSchema(route.body, "input") } },
    };
  }
  if (route.bytesBody) {
    operation.requestBody = {
      required: true,
      content: { "application/octet-stream": { schema: { type: "string", format: "binary" } } },
    };
  }
  operation.responses = {
    [String(route.success.status)]: { description: route.success.description },
    ...errorResponses(codes),
  };
  return operation;
}

/**
 * A navigation route that answers every failure with a redirect (CN-IU11): its success and the
 * failure redirect, no JSON error responses.
 */
function redirectingOperation(
  route: InternalRoute,
  redirect: NonNullable<InternalRoute["failureRedirect"]>,
): Json {
  const operation: Json = { summary: route.summary };
  if (route.public) operation.security = [];
  if (route.roles) operation["x-roles"] = [...route.roles];
  operation.responses = {
    [String(route.success.status)]: { description: route.success.description },
    [String(redirect.status)]: {
      description: redirect.description,
      headers: { Location: { schema: { type: "string" } } },
    },
  };
  return operation;
}

/** The C2 internal tools API document (contract-summary.md, C2). */
export function buildInternalApi(): Json {
  const paths: Json = {};
  for (const [apiPath, methods] of Object.entries(INTERNAL_PATHS)) {
    const item: Json = {};
    for (const [method, route] of Object.entries(methods)) {
      item[method.toLowerCase()] = internalOperation(route);
    }
    paths[apiPath] = item;
  }
  return {
    openapi: "3.1.0",
    info: {
      title: "Hospital Bill Check - internal tools API",
      version: "1.0.0",
      description:
        "Generated from the zod schemas by scripts/generate-openapi.ts; do not edit by hand. rules-access builds the sign-in, health, account and access-log routes (Bolt 12); internal-ui and the other units build the rest. Every answer carries Cache-Control: no-store; state-changing routes check Origin (D-CD8); a STEP_UP_REQUIRED answer names the step-up route in a Link header.",
    },
    servers: [{ url: "/internal/api" }],
    components: {
      securitySchemes: {
        staffSession: {
          type: "apiKey",
          in: "cookie",
          name: "hbc_staff",
          description: "separate from the family cookie; issued after sign-in (C4)",
        },
      },
      schemas: { Error: errorSchema(C2_ERROR_CODES) },
    },
    security: [{ staffSession: [] }],
    paths,
  };
}

/** The two documents by file name, serialised as committed (two-space JSON, final newline). */
export function buildDocuments(): Record<string, string> {
  const serialise = (doc: Json) => `${JSON.stringify(doc, null, 2)}\n`;
  return {
    "family-api.json": serialise(buildFamilyApi()),
    "internal-api.json": serialise(buildInternalApi()),
  };
}

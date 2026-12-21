// Contract tests for document-intake's Group 4 additions (code-generation Steps 51 and 52;
// CN-DI2; R-06): the beta reference-code schemas and routes, the probe route and its token header,
// the probe-session operation, and the registry check that every intake table holding a session ID
// is named by `listSessionKeyedEntities` (or is a short-lived table the sweep and leases clear).
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { SessionId } from "@/contracts/types/ids";
import { SESSION_KEYED_ENTITIES } from "@/contracts/server/registry/sessionKeyed";
import { PROBE_TOKEN_HEADER, PROBE_TOKEN_PATTERN } from "@/contracts/server/routes/probe";
import {
  BetaReferenceCode,
  BetaReferenceCodes,
  ConfirmBetaReferenceCodesShownInput,
  MarkProbeSessionInput,
  MAX_BETA_REFERENCE_CODES,
} from "@/contracts/server/schemas/operations";
import { parseInput } from "@/contracts/server/schemas/parse";
import { BetaCodesShownBody } from "@/contracts/server/schemas/requests";
import { FAMILY_API } from "@/contracts/standins/familyApi";
import { setUp } from "../uploads/harness";

const SESSION = `ses_${"G".repeat(22)}` as SessionId;
const code = (schema: Parameters<typeof parseInput>[0], value: unknown) => {
  const r = parseInput(schema, value);
  return r.ok ? "OK" : r.error.code;
};

describe("the beta reference-code schemas (W14, CN-DI2)", () => {
  it("takes a code of 10 letters and digits only", () => {
    expect(code(BetaReferenceCode, "SYN0000001")).toBe("OK");
    for (const bad of ["SYN000001", "SYN00000012", "SYN-000001", "", 10]) {
      expect(code(BetaReferenceCode, bad)).toBe("VALIDATION_FAILED");
    }
  });

  it("answers at most 80 codes, strictly", () => {
    const codes = Array.from({ length: MAX_BETA_REFERENCE_CODES }, () => "SYN0000001");
    expect(code(BetaReferenceCodes, { referenceCodes: codes })).toBe("OK");
    expect(code(BetaReferenceCodes, { referenceCodes: [...codes, "SYN0000001"] })).toBe(
      "VALIDATION_FAILED",
    );
    expect(code(BetaReferenceCodes, { referenceCodes: [], x: 1 })).toBe("VALIDATION_FAILED");
  });

  it("confirms between 1 and 80 codes for a session, strictly", () => {
    const ok = { sessionId: SESSION, referenceCodes: ["SYN0000001"] };
    expect(code(ConfirmBetaReferenceCodesShownInput, ok)).toBe("OK");
    expect(code(ConfirmBetaReferenceCodesShownInput, { ...ok, referenceCodes: [] })).toBe(
      "VALIDATION_FAILED",
    );
    expect(code(ConfirmBetaReferenceCodesShownInput, { ...ok, fileId: "x" })).toBe(
      "VALIDATION_FAILED",
    );
    expect(code(BetaCodesShownBody, { referenceCodes: ["SYN0000001"] })).toBe("OK");
    expect(code(BetaCodesShownBody, { sessionId: SESSION, referenceCodes: ["SYN0000001"] })).toBe(
      "VALIDATION_FAILED",
    );
  });

  it("takes a session ID for the probe mark", () => {
    expect(code(MarkProbeSessionInput, SESSION)).toBe("OK");
    expect(code(MarkProbeSessionInput, "fil_x")).toBe("VALIDATION_FAILED");
  });
});

describe("the Group 4 routes (C1)", () => {
  it("adds GET /beta/reference-codes, read-only and behind the gates", () => {
    const doc = FAMILY_API["/beta/reference-codes"].GET.doc;
    expect(doc).toMatchObject({ implemented: true, changesState: false, gates: "all" });
  });

  it("adds POST /beta/reference-codes/shown, state-changing with a JSON body", () => {
    const doc = FAMILY_API["/beta/reference-codes/shown"].POST.doc;
    expect(doc).toMatchObject({ implemented: true, changesState: true, bodyType: "json" });
  });

  it("adds POST /probe/session behind the probe token header", () => {
    const doc = FAMILY_API["/probe/session"].POST.doc;
    expect(doc).toMatchObject({ changesState: true, security: "none", errors: ["NOT_FOUND"] });
    expect(Object.keys(doc.requestHeaders ?? {})).toEqual([PROBE_TOKEN_HEADER]);
  });

  it("takes a probe token of 32 to 128 URL-safe characters", () => {
    expect(PROBE_TOKEN_PATTERN.test("a".repeat(32))).toBe(true);
    expect(PROBE_TOKEN_PATTERN.test("a".repeat(31))).toBe(false);
    expect(PROBE_TOKEN_PATTERN.test("a".repeat(129))).toBe(false);
    expect(PROBE_TOKEN_PATTERN.test(`${"a".repeat(31)}/`)).toBe(false);
  });
});

/** Every table a document-intake migration creates, with whether it holds a session ID. */
function intakeTables(): Map<string, boolean> {
  const dir = path.join(process.cwd(), "migrations/document-intake");
  const tables = new Map<string, boolean>();
  for (const name of readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    const sql = readFileSync(path.join(dir, name), "utf8");
    for (const m of sql.matchAll(/CREATE TABLE document_intake\.(\w+) \(([\s\S]*?)\n\);/g)) {
      tables.set(m[1], /^\s*session_id\s/m.test(m[2]));
    }
    for (const m of sql.matchAll(/ALTER TABLE document_intake\.(\w+)[^;]*ADD COLUMN session_id/g)) {
      tables.set(m[1], true);
    }
  }
  return tables;
}

/** The entity each session-keyed table holds. */
const ENTITY_OF_TABLE: Readonly<Record<string, string>> = {
  uploaded_file: "UploadedFile",
  page: "Page",
  uploaded_document: "UploadedDocument",
  intake_rate_count: "IntakeRateCount",
  document_checklist: "DocumentChecklist",
};

/**
 * Tables that hold a session ID for seconds only and are no session data (registry note): a
 * renderer permit is held for one cut and leased for at most 35 s; a waiting ticket is deleted by
 * its own call or by the sweep after 15 s. Neither holds content; both are cleared without the
 * session's deletion.
 */
const TRANSIENT_TABLES = new Set(["renderer_permit", "renderer_ticket"]);

describe("the registry entries of document-intake (BR5.3, BR5.8)", () => {
  it("names every intake table that holds a session ID", () => {
    const tables = intakeTables();
    expect(tables.size).toBeGreaterThanOrEqual(8);
    const declared = new Set(
      SESSION_KEYED_ENTITIES.filter((e) => e.ownerUnit === "document-intake").flatMap((e) => [
        e.entity,
        ...e.children,
      ]),
    );
    for (const [table, holdsSession] of tables) {
      if (!holdsSession || TRANSIENT_TABLES.has(table)) continue;
      expect([table, ENTITY_OF_TABLE[table]]).toEqual([table, expect.any(String)]);
      expect(declared.has(ENTITY_OF_TABLE[table])).toBe(true);
    }
  });

  it("finds the session ID in the tables that hold one, and none in completion_arrival", () => {
    const tables = intakeTables();
    expect(tables.get("uploaded_file")).toBe(true);
    expect(tables.get("intake_rate_count")).toBe(true);
    expect(tables.get("completion_arrival")).toBe(false);
  });

  it("lists the four top-level entities, the checklist row last", () => {
    const h = setUp();
    expect(h.service.listSessionKeyedEntities()).toEqual([
      "UploadedFile",
      "UploadedDocument",
      "IntakeRateCount",
      "DocumentChecklist",
    ]);
    const owned = SESSION_KEYED_ENTITIES.filter((e) => e.ownerUnit === "document-intake").map(
      (e) => e.entity,
    );
    expect(h.service.listSessionKeyedEntities()).toEqual(owned);
  });
});

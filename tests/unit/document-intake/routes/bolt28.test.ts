// Route tests for document-intake Group 2 (code-generation Step 36; C1; D-CD8; BR3.2, BR3.9,
// BR6.4, BR6.5): the type route with its scope, the keep route, the completed listing and the
// offset header, through the contracts container with DOCUMENT_INTAKE_WIRING=unit. Every byte
// and name sent is made up.
import * as keepRoute from "@/app/api/uploads/[fileId]/keep/route";
import * as typeRoute from "@/app/api/uploads/[fileId]/type/route";
import * as uploadFileRoute from "@/app/api/uploads/[fileId]/route";
import * as billStageRoute from "@/app/api/case/bill-stage/route";
import * as uploadsRoute from "@/app/api/uploads/route";
import { CHUNK_SIZE } from "@/contracts/server/schemas/operations";
import { buildFamilyApi } from "@/scripts/openapi/build";
import { apiEnv, call, FOREIGN, jsonOf, sha256, type ApiEnv } from "../../contracts/api/helpers";
import { openSession } from "../../contracts/api/journey";
import { syntheticFile } from "../uploads/harness";

let env: ApiEnv;
beforeEach(async () => {
  process.env.DOCUMENT_INTAKE_WIRING = "unit";
  env = await apiEnv();
});
afterEach(async () => {
  await env.cleanup();
  delete process.env.DOCUMENT_INTAKE_WIRING;
});

const UNKNOWN = `fil_${"F".repeat(22)}`;

async function ready(): Promise<string> {
  const cookie = await openSession();
  const staged = await call(billStageRoute.PUT, "PUT", "/case/bill-stage", {
    cookie,
    json: { billStage: "at-discharge" },
  });
  expect(staged.status).toBe(204);
  return cookie;
}

/** Announces a file and sends `sent` of its bytes, answering its file ID. */
async function sendPart(cookie: string, file: Uint8Array, sent = file.byteLength, name = "a.jpg") {
  const announced = await call(uploadsRoute.POST, "POST", "/uploads", {
    cookie,
    json: {
      fileName: name,
      sizeBytes: file.byteLength,
      sha256: sha256(file),
      mediaType: "image/jpeg",
      groupingKey: "g1",
    },
  });
  expect(announced.status).toBe(201);
  const fileId = String((await jsonOf(announced)).fileId);
  if (sent > 0) {
    const chunk = await call(uploadFileRoute.PATCH, "PATCH", `/uploads/${fileId}`, {
      cookie,
      params: { fileId },
      bytes: file.subarray(0, sent),
      headers: { "Upload-Offset": "0" },
    });
    expect(chunk.status).toBe(204);
  }
  return fileId;
}

const putType = (
  cookie: string,
  fileId: string,
  json: Record<string, unknown>,
  origin?: string | null,
) =>
  call(typeRoute.PUT, "PUT", `/uploads/${fileId}/type`, {
    cookie,
    params: { fileId },
    json,
    ...(origin !== undefined ? { origin } : {}),
  });

const keep = (cookie: string, fileId: string, origin?: string | null) =>
  call(keepRoute.POST, "POST", `/uploads/${fileId}/keep`, {
    cookie,
    params: { fileId },
    ...(origin !== undefined ? { origin } : {}),
  });

async function listed(cookie: string) {
  const response = await call(uploadsRoute.GET, "GET", "/uploads", { cookie });
  expect(response.status).toBe(200);
  return (await jsonOf(response)).files as Record<string, unknown>[];
}

describe("the boundary on the new routes (D-CD8)", () => {
  it.each([
    [
      "PUT /uploads/{fileId}/type, foreign",
      (c: string) => putType(c, UNKNOWN, { documentType: "final-bill" }, FOREIGN),
    ],
    [
      "PUT /uploads/{fileId}/type, missing",
      (c: string) => putType(c, UNKNOWN, { documentType: "final-bill" }, null),
    ],
    ["POST /uploads/{fileId}/keep, foreign", (c: string) => keep(c, UNKNOWN, FOREIGN)],
    ["POST /uploads/{fileId}/keep, missing", (c: string) => keep(c, UNKNOWN, null)],
  ])("%s Origin is refused with 403 and no-store", async (_name, send) => {
    const cookie = await ready();
    const response = await send(cookie);
    expect(response.status).toBe(403);
    expect((await jsonOf(response)).code).toBe("ORIGIN_REJECTED");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("answers 401 SESSION_INVALID on both routes with no session", async () => {
    const type = await call(typeRoute.PUT, "PUT", `/uploads/${UNKNOWN}/type`, {
      params: { fileId: UNKNOWN },
      json: { documentType: "final-bill" },
    });
    const kept = await call(keepRoute.POST, "POST", `/uploads/${UNKNOWN}/keep`, {
      params: { fileId: UNKNOWN },
    });
    expect([type.status, kept.status]).toEqual([401, 401]);
  });
});

describe("PUT /uploads/{fileId}/type (BR6.4)", () => {
  it("sets every photo of the document by default, shown in the listing as the family's", async () => {
    const cookie = await ready();
    const a = await sendPart(cookie, syntheticFile("jpeg", 300, 1));
    const b = await sendPart(cookie, syntheticFile("jpeg", 300, 2));
    const response = await putType(cookie, a, { documentType: "interim-bill" });
    expect(response.status).toBe(204);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const files = await listed(cookie);
    expect(files.map((f) => [f.fileId, f.documentType, f.typeSource])).toEqual([
      [a, "interim-bill", "family"],
      [b, "interim-bill", "family"],
    ]);
  });

  it("sets one photo only with scope file", async () => {
    const cookie = await ready();
    const a = await sendPart(cookie, syntheticFile("jpeg", 300, 3));
    const b = await sendPart(cookie, syntheticFile("jpeg", 300, 4));
    expect((await putType(cookie, b, { documentType: "estimate", scope: "file" })).status).toBe(
      204,
    );
    const files = await listed(cookie);
    expect(files.find((f) => f.fileId === a)?.typeSource).not.toBe("family");
    expect(files.find((f) => f.fileId === b)?.documentType).toBe("estimate");
  });

  it.each([
    ["an unknown type", { documentType: "itemised-bill" }],
    ["an unknown scope", { documentType: "final-bill", scope: "session" }],
    ["an extra field", { documentType: "final-bill", note: "x" }],
  ])("refuses %s with 422 VALIDATION_FAILED", async (_name, json) => {
    const cookie = await ready();
    const a = await sendPart(cookie, syntheticFile("jpeg", 300, 5));
    const response = await putType(cookie, a, json);
    expect(response.status).toBe(422);
    expect((await jsonOf(response)).code).toBe("VALIDATION_FAILED");
  });

  it("answers 404 NOT_FOUND for an unknown file and another session's file", async () => {
    const cookie = await ready();
    const mine = await sendPart(cookie, syntheticFile("jpeg", 300, 6));
    const other = await ready();
    expect((await putType(cookie, UNKNOWN, { documentType: "final-bill" })).status).toBe(404);
    expect((await putType(other, mine, { documentType: "final-bill" })).status).toBe(404);
  });
});

describe("POST /uploads/{fileId}/keep (BR6.5)", () => {
  it("answers 204, twice, and 404 for a removed file", async () => {
    const cookie = await ready();
    const a = await sendPart(cookie, syntheticFile("jpeg", 300, 7));
    const first = await keep(cookie, a);
    expect(first.status).toBe(204);
    expect(first.headers.get("cache-control")).toBe("no-store");
    expect((await keep(cookie, a)).status).toBe(204);
    const removed = await call(uploadFileRoute.DELETE, "DELETE", `/uploads/${a}`, {
      cookie,
      params: { fileId: a },
    });
    expect(removed.status).toBe(204);
    expect((await keep(cookie, a)).status).toBe(404);
  });
});

describe("the listing and the offset (BR3.2, BR3.9)", () => {
  it("lists every BR3.9 field and never a name", async () => {
    const cookie = await ready();
    await sendPart(cookie, syntheticFile("jpeg", 300, 8), 300, "SYNTHETIC-NAME-MARKER.jpg");
    const response = await call(uploadsRoute.GET, "GET", "/uploads", { cookie });
    expect(response.headers.get("cache-control")).toBe("no-store");
    const text = await response.text();
    expect(text).not.toContain("SYNTHETIC-NAME-MARKER");
    const file = (JSON.parse(text) as { files: Record<string, unknown>[] }).files[0];
    for (const key of [
      "fileId",
      "position",
      "uploadState",
      "receivedBytes",
      "sizeBytes",
      "sha256",
      "documentType",
      "typeSource",
      "passwordProtected",
    ]) {
      expect(file).toHaveProperty(key);
    }
    expect(file).not.toHaveProperty("fileName");
  });

  it("answers HEAD with the received bytes in Upload-Offset, and no body", async () => {
    const cookie = await ready();
    const file = syntheticFile("jpeg", CHUNK_SIZE + 900, 9);
    const fileId = await sendPart(cookie, file, CHUNK_SIZE);
    const offset = await call(uploadFileRoute.HEAD, "HEAD", `/uploads/${fileId}`, {
      cookie,
      params: { fileId },
    });
    expect(offset.status).toBe(200);
    expect(offset.headers.get("upload-offset")).toBe(String(CHUNK_SIZE));
    expect(offset.headers.get("cache-control")).toBe("no-store");
    expect(await offset.text()).toBe("");
  });

  it("documents the type and keep routes as built", () => {
    const doc = buildFamilyApi() as {
      paths: Record<string, Record<string, Record<string, unknown>>>;
    };
    expect(doc.paths["/uploads/{fileId}/type"].put["x-skeleton"]).toBe("implemented");
    expect(doc.paths["/uploads/{fileId}/keep"].post["x-skeleton"]).toBe("implemented");
    expect(JSON.stringify(doc.paths["/uploads/{fileId}/type"].put)).toContain("scope");
  });
});

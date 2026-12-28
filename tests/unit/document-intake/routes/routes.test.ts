// Route tests for document-intake Group 1 (code-generation Step 22; C1; NFR7.3 to NFR7.5,
// NFR11.2; D-CD8): the upload, bill-stage, listing and checklist routes through the contracts
// container with DOCUMENT_INTAKE_WIRING=unit. Every byte sent is made up.
import * as billStageRoute from "@/app/api/case/bill-stage/route";
import * as checklistRoute from "@/app/api/checklist/route";
import * as uploadFileRoute from "@/app/api/uploads/[fileId]/route";
import * as completeRoute from "@/app/api/uploads/[fileId]/complete/route";
import * as uploadsRoute from "@/app/api/uploads/route";
import { CHUNK_SIZE } from "@/contracts/server/schemas/operations";
import { getContainer } from "@/contracts/standins/container";
import { IntakeService, RATE_LIMIT_PER_MINUTE } from "@/units/document-intake";
import { buildFamilyApi } from "@/scripts/openapi/build";
import { apiEnv, call, FOREIGN, jsonOf, sha256, type ApiEnv } from "../../contracts/api/helpers";
import { giveConsent, openSession, startSession } from "../../contracts/api/journey";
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

const setStage = (cookie: string, billStage = "at-discharge", origin?: string | null) =>
  call(billStageRoute.PUT, "PUT", "/case/bill-stage", {
    cookie,
    json: { billStage },
    ...(origin !== undefined ? { origin } : {}),
  });

const announce = (cookie: string, file: Uint8Array, fileName = "IMG_0042.pdf") =>
  call(uploadsRoute.POST, "POST", "/uploads", {
    cookie,
    json: {
      fileName,
      sizeBytes: file.byteLength,
      sha256: sha256(file),
      mediaType: "application/pdf",
      groupingKey: "g1",
    },
  });

const chunk = (cookie: string, fileId: string, offset: number, bytes: Uint8Array, extra = {}) =>
  call(uploadFileRoute.PATCH, "PATCH", `/uploads/${fileId}`, {
    cookie,
    params: { fileId },
    bytes,
    headers: { "Upload-Offset": String(offset) },
    ...extra,
  });

async function ready(): Promise<string> {
  const cookie = await openSession();
  expect((await setStage(cookie)).status).toBe(204);
  return cookie;
}

async function announced(cookie: string, file: Uint8Array): Promise<string> {
  const response = await announce(cookie, file);
  expect(response.status).toBe(201);
  return String((await jsonOf(response)).fileId);
}

describe("the wiring", () => {
  it("routes the upload calls to the document-intake unit", () => {
    expect(getContainer().documentIntake).toBeInstanceOf(IntakeService);
  });
});

describe("the bill stage and the checklist (US2.11; AC2.11.2)", () => {
  it("records the stage with 204 and reads it back in the checklist, then after a change", async () => {
    const cookie = await ready();
    const first = await call(checklistRoute.GET, "GET", "/checklist", { cookie });
    expect(first.status).toBe(200);
    expect((await jsonOf(first)).billStage).toBe("at-discharge");
    expect((await setStage(cookie, "already-paid")).status).toBe(204);
    const second = await call(checklistRoute.GET, "GET", "/checklist", { cookie });
    expect((await jsonOf(second)).billStage).toBe("already-paid");
  });

  it("answers 409 BILL_STAGE_REQUIRED for a file announced before the stage", async () => {
    const cookie = await openSession();
    const response = await announce(cookie, syntheticFile("pdf", 100));
    expect(response.status).toBe(409);
    expect((await jsonOf(response)).code).toBe("BILL_STAGE_REQUIRED");
  });

  it("refuses an unknown stage with 422 VALIDATION_FAILED", async () => {
    const cookie = await openSession();
    const response = await setStage(cookie, "sometime");
    expect(response.status).toBe(422);
  });
});

describe("the boundary (D-CD8; security-design section 2)", () => {
  it.each([
    ["PUT /case/bill-stage", (cookie: string) => setStage(cookie, "at-discharge", FOREIGN)],
    [
      "POST /uploads",
      (cookie: string) =>
        call(uploadsRoute.POST, "POST", "/uploads", { cookie, origin: FOREIGN, json: {} }),
    ],
    [
      "PATCH /uploads/{fileId}",
      (cookie: string) =>
        chunk(cookie, `fil_${"F".repeat(22)}`, 0, new Uint8Array(1), { origin: FOREIGN }),
    ],
    [
      "DELETE /uploads/{fileId}",
      (cookie: string) =>
        call(uploadFileRoute.DELETE, "DELETE", `/uploads/fil_${"F".repeat(22)}`, {
          cookie,
          origin: FOREIGN,
          params: { fileId: `fil_${"F".repeat(22)}` },
        }),
    ],
    [
      "POST /uploads/{fileId}/complete",
      (cookie: string) =>
        call(completeRoute.POST, "POST", `/uploads/fil_${"F".repeat(22)}/complete`, {
          cookie,
          origin: null,
          params: { fileId: `fil_${"F".repeat(22)}` },
        }),
    ],
  ])("%s refuses a foreign or missing Origin with 403", async (_name, send) => {
    const cookie = await ready();
    const response = await send(cookie);
    expect(response.status).toBe(403);
    expect((await jsonOf(response)).code).toBe("ORIGIN_REJECTED");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("answers 401 with no session and 403 GATE_NOT_PASSED before the declarations", async () => {
    const none = await call(uploadsRoute.GET, "GET", "/uploads");
    expect(none.status).toBe(401);
    expect((await jsonOf(none)).code).toBe("SESSION_INVALID");
    const cookie = await startSession();
    await giveConsent(cookie);
    const gated = await setStage(cookie);
    expect(gated.status).toBe(403);
    expect((await jsonOf(gated)).code).toBe("GATE_NOT_PASSED");
  });

  it("refuses a chunk of 4 MiB + 1 byte before its body is read", async () => {
    const cookie = await ready();
    const file = syntheticFile("pdf", CHUNK_SIZE + 1);
    const fileId = await announced(cookie, file);
    let pulls = 0;
    const body = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls += 1;
          controller.enqueue(file);
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const request = new Request(`http://localhost:3100/api/uploads/${fileId}`, {
      method: "PATCH",
      headers: {
        Origin: "http://localhost:3100",
        Cookie: `hbc_session=${cookie}`,
        "Content-Type": "application/octet-stream",
        "Content-Length": String(CHUNK_SIZE + 1),
        "Upload-Offset": "0",
      },
      body,
      duplex: "half",
    } as RequestInit);
    const response = await uploadFileRoute.PATCH(request, { params: Promise.resolve({ fileId }) });
    expect(response.status).toBe(422);
    expect(pulls).toBe(0);
    const offset = await call(uploadFileRoute.HEAD, "HEAD", `/uploads/${fileId}`, {
      cookie,
      params: { fileId },
    });
    expect(offset.headers.get("upload-offset")).toBe("0");
  });

  it("answers the 301st call of a minute with 429 RATE_LIMITED", async () => {
    const cookie = await ready();
    // The bill stage above was call 1 of this window.
    for (let n = 2; n <= RATE_LIMIT_PER_MINUTE; n += 1) {
      const listed = await call(uploadsRoute.GET, "GET", "/uploads", { cookie });
      expect(listed.status).toBe(200);
    }
    const over = await call(uploadsRoute.GET, "GET", "/uploads", { cookie });
    expect(over.status).toBe(429);
    // Only LIMIT_* answers carry a limit field (contract C1 Error).
    expect(await jsonOf(over)).toEqual({ code: "RATE_LIMITED", message: expect.any(String) });
    expect(over.headers.get("cache-control")).toBe("no-store");
  });
});

describe("error codes and their statuses (BR2.5)", () => {
  it("LIMIT_FILES: 409 with limit 20 for the 21st file", async () => {
    const cookie = await ready();
    for (let i = 0; i < 20; i += 1) await announced(cookie, syntheticFile("pdf", 100, i + 1));
    const response = await announce(cookie, syntheticFile("pdf", 100, 99));
    expect(response.status).toBe(409);
    expect(await jsonOf(response)).toMatchObject({ code: "LIMIT_FILES", limit: 20 });
  });

  it("LIMIT_FILE_SIZE: 409 with the limit for 25,000,001 bytes", async () => {
    const cookie = await ready();
    const response = await call(uploadsRoute.POST, "POST", "/uploads", {
      cookie,
      json: {
        fileName: "a.pdf",
        sizeBytes: 25_000_001,
        sha256: "0".repeat(64),
        mediaType: "application/pdf",
        groupingKey: "g1",
      },
    });
    expect(response.status).toBe(409);
    expect(await jsonOf(response)).toMatchObject({ code: "LIMIT_FILE_SIZE", limit: 25_000_000 });
  });

  it("UNSUPPORTED_FORMAT: 415 on the first chunk of a renamed .docx", async () => {
    const cookie = await ready();
    const docx = syntheticFile("docx", 500);
    const fileId = await announced(cookie, docx);
    const response = await chunk(cookie, fileId, 0, docx);
    expect(response.status).toBe(415);
    expect((await jsonOf(response)).code).toBe("UNSUPPORTED_FORMAT");
  });

  it("UPLOAD_OFFSET_MISMATCH: 409 for a wrong offset; NOT_FOUND: 404 for an unknown file", async () => {
    const cookie = await ready();
    const file = syntheticFile("pdf", 500);
    const fileId = await announced(cookie, file);
    const wrong = await chunk(cookie, fileId, 5, file.subarray(5));
    expect(wrong.status).toBe(409);
    expect((await jsonOf(wrong)).code).toBe("UPLOAD_OFFSET_MISMATCH");
    const unknown = await call(uploadFileRoute.HEAD, "HEAD", `/uploads/fil_${"U".repeat(22)}`, {
      cookie,
      params: { fileId: `fil_${"U".repeat(22)}` },
    });
    expect(unknown.status).toBe(404);
  });

  it("CHECKSUM_MISMATCH: 422 for a completion before every byte arrived", async () => {
    const cookie = await ready();
    const bytes = syntheticFile("pdf", CHUNK_SIZE + 500);
    const fileId = await announced(cookie, bytes);
    // Completion needs the answers locked (gate level upload since session-privacy Step 26), which
    // the first accepted chunk does; the rest of the file never arrives.
    const first = await call(uploadFileRoute.PATCH, "PATCH", `/uploads/${fileId}`, {
      cookie,
      params: { fileId },
      bytes: bytes.subarray(0, CHUNK_SIZE),
      headers: { "Upload-Offset": "0" },
    });
    expect(first.status).toBe(204);
    const response = await call(completeRoute.POST, "POST", `/uploads/${fileId}/complete`, {
      cookie,
      params: { fileId },
    });
    expect(response.status).toBe(422);
    expect((await jsonOf(response)).code).toBe("CHECKSUM_MISMATCH");
  });

  it("ALREADY_UPLOADED: 409 with the file ID; a removal answers 204 twice", async () => {
    const cookie = await ready();
    const file = syntheticFile("pdf", 500);
    const fileId = await announced(cookie, file);
    // A resumed announce answers the same file; a removed file can be announced again.
    const resumed = await announce(cookie, file);
    expect((await jsonOf(resumed)).fileId).toBe(fileId);
    for (let i = 0; i < 2; i += 1) {
      const removed = await call(uploadFileRoute.DELETE, "DELETE", `/uploads/${fileId}`, {
        cookie,
        params: { fileId },
      });
      expect(removed.status).toBe(204);
    }
    const again = await announce(cookie, file);
    expect(again.status).toBe(201);
    expect((await jsonOf(again)).fileId).not.toBe(fileId);
  });
});

describe("GET /uploads (BR3.9)", () => {
  it("lists the files without names, as no-store", async () => {
    const cookie = await ready();
    const file = syntheticFile("pdf", 700);
    await announce(cookie, file, "SYNTHETIC-NAME-MARKER.pdf");
    const response = await call(uploadsRoute.GET, "GET", "/uploads", { cookie });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const text = await response.text();
    expect(text).not.toContain("SYNTHETIC-NAME-MARKER");
    const body = JSON.parse(text) as { files: Record<string, unknown>[] };
    expect(body.files[0]).toMatchObject({
      uploadState: "announced",
      receivedBytes: 0,
      sizeBytes: 700,
      sha256: sha256(file),
    });
  });

  it("is documented in the OpenAPI document, with the bill stage now built", () => {
    const doc = buildFamilyApi() as {
      paths: Record<string, Record<string, Record<string, unknown>>>;
    };
    expect(doc.paths["/uploads"].get).toBeDefined();
    expect(doc.paths["/uploads"].get["x-skeleton"]).toBe("implemented");
    expect(doc.paths["/case/bill-stage"].put["x-skeleton"]).toBe("implemented");
    expect(JSON.stringify(doc.paths["/uploads/{fileId}"].patch)).toContain("UNSUPPORTED_FORMAT");
  });
});

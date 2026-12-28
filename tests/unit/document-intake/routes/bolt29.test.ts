// Route tests for document-intake Group 3 (code-generation Step 49; C1; D-CD8; BR5.1 to BR5.4,
// BR7.5, BR7.7; security-design section 10): the password route with `attemptsLeft` and
// PASSWORD_ATTEMPTS_USED, the password never echoed or logged, its raw-body checks, the skip
// route's Origin check, and the page prompts in `GET /checklist`. Through the contracts container
// with the unit wired and a scripted fake renderer. Every byte, page and password is made up.
import * as checklistRoute from "@/app/api/checklist/route";
import * as billStageRoute from "@/app/api/case/bill-stage/route";
import * as skipRoute from "@/app/api/pages/[pageId]/skip/route";
import * as completeRoute from "@/app/api/uploads/[fileId]/complete/route";
import * as passwordRoute from "@/app/api/uploads/[fileId]/password/route";
import * as uploadFileRoute from "@/app/api/uploads/[fileId]/route";
import * as uploadsRoute from "@/app/api/uploads/route";
import type { PageId, SessionId } from "@/contracts/types/ids";
import { processSingleton } from "@/contracts/server/config/processSingleton";
import { readRuntimeConfig } from "@/contracts/server/config/runtimeConfig";
import { Checklist } from "@/contracts/server/schemas/shapes";
import { createContainer, getContainer } from "@/contracts/standins/container";
import { buildFamilyApi } from "@/scripts/openapi/build";
import { apiEnv, call, FOREIGN, jsonOf, sha256, type ApiEnv } from "../../contracts/api/helpers";
import { openSession } from "../../contracts/api/journey";
import { captureLogs, type CapturedLogs } from "../../contracts/harness/logCapture";
import { answerBytes, FakeTransport, type SeenRequest } from "../render/fakeRenderer";
import { okRun, outcomeRun, syntheticFile } from "../uploads/harness";

const RIGHT = "synthetic-route-right-9";
const WRONG = (n: number) => `synthetic-route-wrong-${n}`;

let env: ApiEnv;
let transport: FakeTransport;
let logs: CapturedLogs;
const script: {
  next: (run: number, request: SeenRequest) => ReturnType<ReturnType<typeof okRun>>;
} = { next: okRun(1) };

function passwordScript(run: number, request: SeenRequest) {
  if (request.password === RIGHT) return okRun(2)(run, request);
  if (request.password === "") return outcomeRun("encrypted")(run, request);
  return {
    answer: answerBytes({ requestId: request.header.requestId, outcome: "wrong-password" }),
  };
}

beforeEach(async () => {
  process.env.DOCUMENT_INTAKE_WIRING = "unit";
  env = await apiEnv();
  transport = new FakeTransport((run, request) => script.next(run, request));
  const config = readRuntimeConfig(process.env);
  if (!config.ok) throw new Error(config.error.reason);
  processSingleton("stand-in-container", () =>
    createContainer(config.value, { intakeWiring: "unit", intake: { transport } }),
  );
  logs = captureLogs();
});
afterEach(async () => {
  logs.stop();
  await env.cleanup();
  delete process.env.DOCUMENT_INTAKE_WIRING;
});

const UNKNOWN_FILE = `fil_${"F".repeat(22)}`;
const UNKNOWN_PAGE = `pag_${"P".repeat(22)}`;

async function ready(): Promise<string> {
  const cookie = await openSession();
  const staged = await call(billStageRoute.PUT, "PUT", "/case/bill-stage", {
    cookie,
    json: { billStage: "at-discharge" },
  });
  expect(staged.status).toBe(204);
  return cookie;
}

async function sessionOf(cookie: string): Promise<SessionId> {
  const resolved = await getContainer().sessionPrivacy.resolveSession({ cookieValue: cookie });
  if (!resolved.ok) throw new Error("no session");
  return resolved.value.sessionId;
}

/** Uploads and completes a synthetic PDF, answering its file ID and the completion's status. */
async function uploaded(cookie: string, seed: number) {
  const file = syntheticFile("pdf", 800, seed);
  const announced = await call(uploadsRoute.POST, "POST", "/uploads", {
    cookie,
    json: {
      fileName: "statement.pdf",
      sizeBytes: file.byteLength,
      sha256: sha256(file),
      mediaType: "application/pdf",
      groupingKey: `g${seed}`,
    },
  });
  expect(announced.status).toBe(201);
  const fileId = String((await jsonOf(announced)).fileId);
  const chunk = await call(uploadFileRoute.PATCH, "PATCH", `/uploads/${fileId}`, {
    cookie,
    params: { fileId },
    bytes: file,
    headers: { "Upload-Offset": "0" },
  });
  expect(chunk.status).toBe(204);
  const completed = await call(completeRoute.POST, "POST", `/uploads/${fileId}/complete`, {
    cookie,
    params: { fileId },
  });
  return { fileId, completed };
}

/** A locked file: the fake answers encrypted with no password. */
async function locked(cookie: string, seed = 1): Promise<string> {
  script.next = passwordScript;
  const { fileId, completed } = await uploaded(cookie, seed);
  expect(completed.status).toBe(422);
  expect((await jsonOf(completed)).code).toBe("PASSWORD_REQUIRED");
  return fileId;
}

const sendPassword = (
  cookie: string | undefined,
  fileId: string,
  body: { json?: unknown; bytes?: Uint8Array; origin?: string | null },
) =>
  call(passwordRoute.POST, "POST", `/uploads/${fileId}/password`, {
    ...(cookie ? { cookie } : {}),
    params: { fileId },
    ...body,
  });

const skip = (cookie: string, pageId: string, origin?: string | null) =>
  call(skipRoute.POST, "POST", `/pages/${pageId}/skip`, {
    cookie,
    params: { pageId },
    ...(origin !== undefined ? { origin } : {}),
  });

describe("the boundary on the Group 3 routes (D-CD8)", () => {
  it.each([
    [
      "password, foreign",
      (c: string) => sendPassword(c, UNKNOWN_FILE, { json: { password: RIGHT }, origin: FOREIGN }),
    ],
    [
      "password, missing",
      (c: string) => sendPassword(c, UNKNOWN_FILE, { json: { password: RIGHT }, origin: null }),
    ],
    ["skip, foreign", (c: string) => skip(c, UNKNOWN_PAGE, FOREIGN)],
    ["skip, missing", (c: string) => skip(c, UNKNOWN_PAGE, null)],
  ])("%s Origin is refused with 403 and no-store", async (_name, send) => {
    const cookie = await ready();
    const response = await send(cookie);
    expect(response.status).toBe(403);
    expect((await jsonOf(response)).code).toBe("ORIGIN_REJECTED");
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("answers 401 on both routes with no session, and 404 for unknown IDs", async () => {
    const noSession = await sendPassword(undefined, UNKNOWN_FILE, { json: { password: RIGHT } });
    expect(noSession.status).toBe(401);
    const cookie = await ready();
    // The password route needs the answers locked (gate level upload since session-privacy
    // Step 26), as the first accepted chunk of any file does.
    expect((await getContainer().sessionPrivacy.lockAnswers(cookie as SessionId)).ok).toBe(true);
    const file = await sendPassword(cookie, UNKNOWN_FILE, { json: { password: RIGHT } });
    const page = await skip(cookie, UNKNOWN_PAGE);
    expect([file.status, page.status]).toEqual([404, 404]);
  });
});

describe("POST /uploads/{fileId}/password (BR5.1 to BR5.4)", () => {
  it("answers 422 PASSWORD_WRONG with attempts left 4, 3, 2, 1, never echoing the password", async () => {
    const cookie = await ready();
    const fileId = await locked(cookie);
    const left: unknown[] = [];
    for (let n = 1; n <= 4; n += 1) {
      const response = await sendPassword(cookie, fileId, { json: { password: WRONG(n) } });
      expect(response.status).toBe(422);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const text = await response.text();
      expect(text).not.toContain(WRONG(n));
      const body = JSON.parse(text) as Record<string, unknown>;
      expect(body.code).toBe("PASSWORD_WRONG");
      left.push(body.attemptsLeft);
    }
    expect(left).toEqual([4, 3, 2, 1]);
    const listing = await call(uploadsRoute.GET, "GET", "/uploads", { cookie });
    expect(((await jsonOf(listing)).files as Record<string, unknown>[])[0]).toMatchObject({
      uploadState: "locked",
      attemptsLeft: 1,
    });
  });

  it("answers 422 PASSWORD_ATTEMPTS_USED on the fifth wrong password", async () => {
    const cookie = await ready();
    const fileId = await locked(cookie);
    for (let n = 1; n <= 4; n += 1)
      await sendPassword(cookie, fileId, { json: { password: WRONG(n) } });
    const fifth = await sendPassword(cookie, fileId, { json: { password: WRONG(5) } });
    expect(fifth.status).toBe(422);
    expect((await jsonOf(fifth)).code).toBe("PASSWORD_ATTEMPTS_USED");
  });

  it("answers 204 for the right password, which reaches the renderer as sent", async () => {
    const cookie = await ready();
    const fileId = await locked(cookie);
    const response = await sendPassword(cookie, fileId, { json: { password: RIGHT } });
    expect(response.status).toBe(204);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(transport.seen.at(-1)?.password).toBe(RIGHT);
    const listing = await call(uploadsRoute.GET, "GET", "/uploads", { cookie });
    expect(((await jsonOf(listing)).files as Record<string, unknown>[])[0]).toMatchObject({
      uploadState: "complete",
      pageCount: 2,
    });
  });

  it("decodes JSON escapes in the password to its UTF-8 bytes", async () => {
    const cookie = await ready();
    const fileId = await locked(cookie);
    const escaped = new TextEncoder().encode(
      '{ "password" : "synthetic-\\u00e9\\ud83d\\ude00-\\"q\\"" }',
    );
    await sendPassword(cookie, fileId, { bytes: escaped });
    expect(transport.seen.at(-1)?.password).toBe('synthetic-é😀-"q"');
  });

  it.each([
    ["an extra member", '{"password":"synthetic-x","more":1}'],
    ["a second password", '{"password":"synthetic-x","password":"synthetic-y"}'],
    ["an empty password", '{"password":""}'],
    ["a number", '{"password":12345}'],
    ["no object", '"synthetic-x"'],
    ["broken JSON", '{"password":"synthetic-x"'],
    ["trailing bytes", '{"password":"synthetic-x"} x'],
    ["a bad escape", '{"password":"synthetic-\\x"}'],
    ["a lone surrogate", '{"password":"synthetic-\\ud83d"}'],
    ["over 1,024 bytes", `{"password":"${"p".repeat(1025)}"}`],
  ])("refuses %s with 422 VALIDATION_FAILED and no renderer run", async (_name, body) => {
    const cookie = await ready();
    const fileId = await locked(cookie);
    const opened = transport.opened;
    const response = await sendPassword(cookie, fileId, { bytes: new TextEncoder().encode(body) });
    expect(response.status).toBe(422);
    expect((await jsonOf(response)).code).toBe("VALIDATION_FAILED");
    expect(transport.opened).toBe(opened);
  });

  it("refuses a password body over 8 KiB and invalid UTF-8", async () => {
    const cookie = await ready();
    const fileId = await locked(cookie);
    const big = await sendPassword(cookie, fileId, {
      bytes: new TextEncoder().encode(`{"password":"${"\\u0041".repeat(1500)}"}`),
    });
    expect(big.status).toBe(422);
    const raw = new Uint8Array([
      ...new TextEncoder().encode('{"password":"a'),
      0xc3,
      0x28,
      0x22,
      0x7d,
    ]);
    const bad = await sendPassword(cookie, fileId, { bytes: raw });
    expect(bad.status).toBe(422);
  });

  it("takes a password of exactly 1,024 bytes to the renderer", async () => {
    const cookie = await ready();
    const fileId = await locked(cookie);
    const response = await sendPassword(cookie, fileId, { json: { password: "é".repeat(512) } });
    expect(response.status).toBe(422);
    expect((await jsonOf(response)).code).toBe("PASSWORD_WRONG");
    expect(transport.seen.at(-1)?.password).toBe("é".repeat(512));
  });

  it("writes no password into any log line", async () => {
    const cookie = await ready();
    const fileId = await locked(cookie);
    await sendPassword(cookie, fileId, { json: { password: WRONG(1) } });
    await sendPassword(cookie, fileId, { json: { password: RIGHT } });
    expect(logs.raw()).not.toContain(WRONG(1));
    expect(logs.raw()).not.toContain(RIGHT);
  });
});

describe("POST /pages/{pageId}/skip and the page prompts in GET /checklist (BR7.5, BR7.7)", () => {
  async function unreadablePage(cookie: string): Promise<PageId> {
    script.next = okRun(2);
    const { completed } = await uploaded(cookie, 40);
    expect(completed.status).toBe(200);
    const sessionId = await sessionOf(cookie);
    const intake = getContainer().documentIntake;
    const pages = await intake.pagesToProcess(sessionId);
    if (!pages.ok) throw new Error("pages");
    await intake.recordReadResults({
      sessionId,
      pageId: pages.value[0].pageId,
      readState: "read",
      contentFound: true,
    });
    await intake.recordReadResults({
      sessionId,
      pageId: pages.value[1].pageId,
      readState: "unreadable",
    });
    return pages.value[1].pageId;
  }

  const checklist = async (cookie: string) => {
    const response = await call(checklistRoute.GET, "GET", "/checklist", { cookie });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    return Checklist.parse(await response.json());
  };

  it("answers the unreadable prompt in the checklist's shape, then 204 for skip and the prompt goes", async () => {
    const cookie = await ready();
    const pageId = await unreadablePage(cookie);
    const before = await checklist(cookie);
    expect(before.pagePrompts).toContainEqual(
      expect.objectContaining({ prompt: "unreadable", pageId, pageNumber: 2 }),
    );
    const skipped = await skip(cookie, pageId);
    expect(skipped.status).toBe(204);
    expect(skipped.headers.get("cache-control")).toBe("no-store");
    const after = await checklist(cookie);
    expect(after.pagePrompts.map((p) => p.prompt)).not.toContain("unreadable");
  });

  it("answers 422 for a skip of a page that was read", async () => {
    const cookie = await ready();
    await unreadablePage(cookie);
    const sessionId = await sessionOf(cookie);
    const pages = await getContainer().documentIntake.pagesToProcess(sessionId);
    if (!pages.ok) throw new Error("pages");
    const response = await skip(cookie, pages.value[0].pageId);
    expect(response.status).toBe(422);
    expect((await jsonOf(response)).code).toBe("VALIDATION_FAILED");
  });

  it("is documented in the OpenAPI document as built, with its errors", () => {
    const doc = buildFamilyApi() as {
      paths: Record<string, Record<string, { responses: Record<string, { description: string }> }>>;
    };
    const password = doc.paths["/uploads/{fileId}/password"].post;
    expect(password.responses["204"]).toBeDefined();
    expect(JSON.stringify(password.responses)).toContain("PASSWORD_ATTEMPTS_USED");
    expect(doc.paths["/pages/{pageId}/skip"].post.responses["204"]).toBeDefined();
  });
});

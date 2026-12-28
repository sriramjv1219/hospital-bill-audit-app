// Step 28: session-privacy's C1 routes through the real app/api route modules and the wired unit
// (functional-spec section 12.1; NFR7.4 to NFR7.8; security-design sections 5 and 6). Synthetic
// sessions and made-up bytes only.
import * as betaConsentRoute from "@/app/api/beta-consent/route";
import * as consentRoute from "@/app/api/consent/route";
import * as declarationRoute from "@/app/api/declaration/route";
import * as finishRoute from "@/app/api/session/finish/route";
import * as keepAliveRoute from "@/app/api/session/keep-alive/route";
import * as sessionRoute from "@/app/api/session/route";
import * as statusRoute from "@/app/api/session/status/route";
import * as storageConsentRoute from "@/app/api/storage-consent/route";
import * as passwordRoute from "@/app/api/uploads/[fileId]/password/route";
import type { SessionId } from "@/contracts/types/ids";
import { fail } from "@/contracts/server/errors/result";
import type { BoundaryHandler } from "@/contracts/server/routes/boundary";
import { getContainer } from "@/contracts/standins/container";
import { FAMILY_API } from "@/contracts/standins/familyApi";
import { TEXT_VERSIONS } from "@/text/catalogue";
import { buildFamilyApi } from "@/scripts/openapi/build";
import { apiEnv, call, cookieFrom, jsonOf, type ApiEnv } from "../../contracts/api/helpers";
import {
  announce,
  complete,
  giveConsent,
  openSession,
  sendChunk,
  setBillStage,
  startSession,
} from "../../contracts/api/journey";
import { sessionStateOf } from "../../contracts/harness/standIns";

let env: ApiEnv;
beforeEach(async () => (env = await apiEnv()));
afterEach(async () => {
  jest.restoreAllMocks();
  await env.cleanup();
});

const CONSENT = {
  noticeShown: true,
  processingConsent: true,
  noticeVersion: TEXT_VERSIONS.notice,
  consentWordingVersion: TEXT_VERSIONS.consentWording,
};

const unit = () => getContainer().sessionPrivacyUnit;
const view = async (cookie: string) => {
  const read = await unit().store.readSession(cookie as SessionId);
  if (!read.ok) throw new Error("read");
  return read.value;
};

/** A synthetic PDF's first bytes, enough for the format check. */
const PDF = new TextEncoder().encode("%PDF-1.7\n% made-up test bytes only\n");

async function announced(cookie: string, size = PDF.byteLength) {
  await setBillStage(cookie);
  const response = await announce(cookie, size);
  expect(response.status).toBe(201);
  return String((await jsonOf(response)).fileId);
}

describe("POST /api/session", () => {
  it("answers 201 with a cookie for a new session and 200 for a kept one, both no-store", async () => {
    const first = await call(sessionRoute.POST, "POST", "/session");
    expect(first.status).toBe(201);
    const cookie = cookieFrom(first)!;
    const again = await call(sessionRoute.POST, "POST", "/session", { cookie });
    expect(again.status).toBe(200);
    for (const response of [first, again]) {
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("with replaceExisting discards the old session and answers previousDeleted (CN-SP11)", async () => {
    const old = await openSession();
    const response = await call(sessionRoute.POST, "POST", "/session", {
      cookie: old,
      json: { replaceExisting: true },
    });
    expect(response.status).toBe(201);
    expect(await jsonOf(response)).toEqual({ previousDeleted: true });
    expect(cookieFrom(response)).not.toBe(old);
    expect(await sessionStateOf(getContainer(), old as SessionId)).toBe("ENDED");
  });

  it("refuses an unknown body field with 422", async () => {
    const response = await call(sessionRoute.POST, "POST", "/session", { json: { x: 1 } });
    expect(response.status).toBe(422);
  });
});

describe("the end routes", () => {
  it("DELETE /api/session answers 202 { deleted: true } and clears the cookie; the cookie then fails", async () => {
    const cookie = await openSession();
    const response = await call(sessionRoute.DELETE, "DELETE", "/session", { cookie });
    expect(response.status).toBe(202);
    expect(await jsonOf(response)).toEqual({ deleted: true });
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
    const again = await call(sessionRoute.DELETE, "DELETE", "/session", { cookie });
    expect(again.status).toBe(401);
  });

  it("DELETE /api/session and POST /api/session/finish answer an ENDING session (CN-SP15)", async () => {
    for (const [handler, method, path] of [
      [sessionRoute.DELETE, "DELETE", "/session"],
      [finishRoute.POST, "POST", "/session/finish"],
    ] as const) {
      const cookie = await openSession();
      await unit().store.markEnding(cookie as SessionId, { reason: "idle", now: Date.now() });
      const response = await call(handler as BoundaryHandler, method, path, { cookie });
      expect(response.status).toBe(202);
      expect(await jsonOf(response)).toEqual({ deleted: true });
    }
  });

  it("POST /api/session/finish answers 202 { deleted } and refuses a foreign Origin", async () => {
    const cookie = await openSession();
    const foreign = await call(finishRoute.POST, "POST", "/session/finish", {
      cookie,
      origin: "https://attacker.example",
    });
    expect(foreign.status).toBe(403);
    const response = await call(finishRoute.POST, "POST", "/session/finish", { cookie });
    expect(response.status).toBe(202);
    expect(await jsonOf(response)).toEqual({ deleted: true });
  });
});

describe("consent, declaration, beta and storage", () => {
  it("POST /api/consent: 204, 422 for an unknown version ID, 409 ANSWERS_LOCKED after the lock", async () => {
    const cookie = await startSession();
    const unknown = await call(consentRoute.POST, "POST", "/consent", {
      cookie,
      json: { ...CONSENT, noticeVersion: "notice-1999-01-01" },
    });
    expect(unknown.status).toBe(422);
    expect(
      (await call(consentRoute.POST, "POST", "/consent", { cookie, json: CONSENT })).status,
    ).toBe(204);
    await call(declarationRoute.POST, "POST", "/declaration", {
      cookie,
      json: { relationship: "self", authorisedToShare: true },
    });
    await unit().service.lockAnswers(cookie as SessionId);
    const locked = await call(consentRoute.POST, "POST", "/consent", { cookie, json: CONSENT });
    expect(locked.status).toBe(409);
    expect((await jsonOf(locked)).code).toBe("ANSWERS_LOCKED");
  });

  it("POST /api/declaration refuses the adult path with no declaration and a field of another path", async () => {
    const cookie = await startSession();
    await giveConsent(cookie);
    const none = await call(declarationRoute.POST, "POST", "/declaration", {
      cookie,
      json: { relationship: "parent", authorisedToShare: true, patientIsMinor: false },
    });
    expect(none.status).toBe(422);
    const wrong = await call(declarationRoute.POST, "POST", "/declaration", {
      cookie,
      json: { relationship: "self", authorisedToShare: true, guardianDeclared: true },
    });
    expect(wrong.status).toBe(422);
    const one = await call(declarationRoute.POST, "POST", "/declaration", {
      cookie,
      json: {
        relationship: "parent",
        authorisedToShare: true,
        patientIsMinor: false,
        adultDeclaration: "patient-cannot-decide",
      },
    });
    expect(one.status).toBe(204);
  });

  it("POST /api/beta-consent answers 422 while the beta switch is off", async () => {
    const cookie = await openSession();
    const response = await call(betaConsentRoute.POST, "POST", "/beta-consent", {
      cookie,
      json: { agree: true, betaTextVersion: TEXT_VERSIONS.beta },
    });
    expect(response.status).toBe(422);
  });

  it("POST /api/storage-consent answers 403 GATE_NOT_PASSED before the report is ready (S22)", async () => {
    const cookie = await openSession();
    const response = await call(storageConsentRoute.POST, "POST", "/storage-consent", {
      cookie,
      json: { keep: true },
    });
    expect(response.status).toBe(403);
    expect((await jsonOf(response)).code).toBe("GATE_NOT_PASSED");
  });
});

describe("keep-alive and status", () => {
  it("POST /api/session/keep-alive answers 204 and moves the activity", async () => {
    const cookie = await openSession();
    const before = (await view(cookie))!.session.lastActivityAt;
    await new Promise((r) => setTimeout(r, 5));
    const response = await call(keepAliveRoute.POST, "POST", "/session/keep-alive", { cookie });
    expect(response.status).toBe(204);
    expect((await view(cookie))!.session.lastActivityAt).toBeGreaterThan(before);
  });

  it("GET /api/session/status answers the idle state and is not activity", async () => {
    const cookie = await openSession();
    const before = (await view(cookie))!.session.lastActivityAt;
    const response = await call(statusRoute.GET, "GET", "/session/status", { cookie });
    expect(response.status).toBe(200);
    expect(await jsonOf(response)).toEqual({ idleSeconds: 0, warn: false, paused: false });
    expect((await view(cookie))!.session.lastActivityAt).toBe(before);
  });
});

describe("the call limit (NFR7.7)", () => {
  const refusable: [string, BoundaryHandler, string, unknown][] = [
    ["POST /consent", consentRoute.POST, "/consent", CONSENT],
    [
      "POST /declaration",
      declarationRoute.POST,
      "/declaration",
      { relationship: "self", authorisedToShare: true },
    ],
    [
      "POST /beta-consent",
      betaConsentRoute.POST,
      "/beta-consent",
      { agree: false, betaTextVersion: TEXT_VERSIONS.beta },
    ],
    ["POST /storage-consent", storageConsentRoute.POST, "/storage-consent", { keep: false }],
    ["POST /session/keep-alive", keepAliveRoute.POST, "/session/keep-alive", undefined],
  ];

  it.each(refusable)(
    "%s answers 429 RATE_LIMITED on the 61st call in a minute",
    async (_label, handler, path, json) => {
      const cookie = await openSession();
      jest.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 2, 2, 10, 0, 30));
      for (let i = 0; i < 60; i += 1) {
        const response = await call(handler, "POST", path, { cookie, json });
        expect(response.status).not.toBe(429);
      }
      const over = await call(handler, "POST", path, { cookie, json });
      expect(over.status).toBe(429);
      expect((await jsonOf(over)).code).toBe("RATE_LIMITED");
    },
  );

  it("never refuses Discard or 'I'm done' over the limit; they still end the session", async () => {
    for (const [handler, method, path] of [
      [sessionRoute.DELETE, "DELETE", "/session"],
      [finishRoute.POST, "POST", "/session/finish"],
    ] as const) {
      const cookie = await openSession();
      jest.spyOn(Date, "now").mockReturnValue(Date.UTC(2026, 2, 2, 10, 0, 30));
      for (let i = 0; i < 60; i += 1) {
        await call(keepAliveRoute.POST, "POST", "/session/keep-alive", { cookie });
      }
      const ended = await call(handler as BoundaryHandler, method, path, { cookie });
      expect(ended.status).toBe(202);
      jest.restoreAllMocks();
      expect(await sessionStateOf(getContainer(), cookie as SessionId)).toBe("ENDED");
    }
  });
});

describe("the chunk route and the lock (security-design section 6)", () => {
  it("row 1: a chunk refused by checkChunk leaves the answers unlocked", async () => {
    const cookie = await openSession();
    const fileId = await announced(cookie);
    const wrongOffset = await sendChunk(cookie, fileId, 5, PDF);
    expect(wrongOffset.status).toBe(409);
    expect((await view(cookie))!.session.answersLockedAt).toBeUndefined();
  });

  it("row 2: a chunk that passes checkChunk but whose lock is refused stores nothing", async () => {
    const cookie = await openSession();
    const fileId = await announced(cookie);
    jest
      .spyOn(getContainer().sessionPrivacy, "lockAnswers")
      .mockResolvedValue(fail("STORE_UNAVAILABLE", "synthetic outage"));
    const sent = await sendChunk(cookie, fileId, 0, PDF);
    expect(sent.status).toBe(503);
    expect((await view(cookie))!.session.answersLockedAt).toBeUndefined();
    const listed = await getContainer().documentIntake.receivedOffset({
      sessionId: cookie as SessionId,
      fileId: fileId as never,
    });
    expect(listed.ok && listed.value).toMatchObject({ offset: 0 });
  });

  it("row 3: when appendChunk fails after the lock, the answers stay locked", async () => {
    const cookie = await openSession();
    const fileId = await announced(cookie);
    jest
      .spyOn(getContainer().documentIntake, "appendChunk")
      .mockResolvedValue(fail("STORE_UNAVAILABLE", "synthetic outage"));
    const sent = await sendChunk(cookie, fileId, 0, PDF);
    expect(sent.status).toBe(503);
    expect((await view(cookie))!.session.answersLockedAt).toBeDefined();
  });

  it("row 4: an accepted chunk locks the answers; later chunks skip the check", async () => {
    const cookie = await openSession();
    const fileId = await announced(cookie);
    const check = jest.spyOn(getContainer().documentIntake, "checkChunk");
    expect((await sendChunk(cookie, fileId, 0, PDF)).status).toBe(204);
    expect((await view(cookie))!.session.answersLockedAt).toBeDefined();
    expect(check).toHaveBeenCalledTimes(1);
    const resolved = await unit().service.resolveSession({ cookieValue: cookie });
    expect(resolved.ok && resolved.value.answersLocked).toBe(true);
  });

  it("refuses the first chunk with 403 when a gate closed after the file was announced (S8)", async () => {
    const cookie = await openSession();
    const fileId = await announced(cookie);
    await call(consentRoute.POST, "POST", "/consent", {
      cookie,
      json: { ...CONSENT, processingConsent: false },
    });
    const sent = await sendChunk(cookie, fileId, 0, PDF);
    expect(sent.status).toBe(403);
  });
});

describe("gate level upload", () => {
  it("complete and password answer 403 while the answers are unlocked", async () => {
    const cookie = await openSession();
    const fileId = await announced(cookie);
    expect((await complete(cookie, fileId)).status).toBe(403);
    const password = await call(passwordRoute.POST, "POST", `/uploads/${fileId}/password`, {
      cookie,
      params: { fileId },
      json: { password: "made-up-password-123" },
    });
    expect(password.status).toBe(403);
  });
});

describe("the call count (NFR3.1; onOutcome)", () => {
  it("counts each of the nine route operations once, failed only for INTERNAL and STORE_UNAVAILABLE", async () => {
    const cookie = await openSession();
    await unit().store.takeCalls(Number.MAX_SAFE_INTEGER);
    await call(sessionRoute.POST, "POST", "/session", { cookie });
    await call(statusRoute.GET, "GET", "/session/status", { cookie });
    await call(keepAliveRoute.POST, "POST", "/session/keep-alive", { cookie });
    await call(consentRoute.POST, "POST", "/consent", { cookie, json: CONSENT });
    await call(declarationRoute.POST, "POST", "/declaration", {
      cookie,
      json: { relationship: "self", authorisedToShare: true },
    });
    await call(betaConsentRoute.POST, "POST", "/beta-consent", {
      cookie,
      json: { agree: false, betaTextVersion: TEXT_VERSIONS.beta },
    });
    await call(storageConsentRoute.POST, "POST", "/storage-consent", {
      cookie,
      json: { keep: false },
    });
    await call(finishRoute.POST, "POST", "/session/finish", { cookie });
    await call(sessionRoute.DELETE, "DELETE", "/session", { cookie });
    await new Promise((r) => setTimeout(r, 20));
    const taken = await unit().store.takeCalls(Number.MAX_SAFE_INTEGER);
    const total = taken.ok ? taken.value.reduce((n, m) => n + m.calls, 0) : -1;
    const failed = taken.ok ? taken.value.reduce((n, m) => n + m.failed, 0) : -1;
    expect(total).toBe(9);
    expect(failed).toBe(0);
  });

  it("counts a resolve failure of STORE_UNAVAILABLE as failed", async () => {
    const cookie = await openSession();
    await unit().store.takeCalls(Number.MAX_SAFE_INTEGER);
    jest
      .spyOn(getContainer().sessionPrivacy, "resolveSession")
      .mockResolvedValue(fail("STORE_UNAVAILABLE", "synthetic outage"));
    const response = await call(statusRoute.GET, "GET", "/session/status", { cookie });
    expect(response.status).toBe(503);
    await new Promise((r) => setTimeout(r, 20));
    const taken = await unit().store.takeCalls(Number.MAX_SAFE_INTEGER);
    expect(taken.ok && taken.value.reduce((n, m) => n + m.failed, 0)).toBe(1);
  });
});

describe("the route documents", () => {
  it("sends no-store on every session-privacy route", async () => {
    const cookie = await openSession();
    const routes: [BoundaryHandler, string, string][] = [
      [statusRoute.GET, "GET", "/session/status"],
      [keepAliveRoute.POST, "POST", "/session/keep-alive"],
      [storageConsentRoute.POST, "POST", "/storage-consent"],
      [betaConsentRoute.POST, "POST", "/beta-consent"],
      [consentRoute.POST, "POST", "/consent"],
      [declarationRoute.POST, "POST", "/declaration"],
      [finishRoute.POST, "POST", "/session/finish"],
      [sessionRoute.DELETE, "DELETE", "/session"],
    ];
    for (const [handler, method, path] of routes) {
      const json = method === "GET" ? undefined : {};
      const response = await call(handler, method, path, { cookie, json });
      expect(response.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("documents RATE_LIMITED on the five refusable routes and the end routes' { deleted }", () => {
    const doc = buildFamilyApi() as {
      paths: Record<string, Record<string, { responses: Record<string, unknown> }>>;
    };
    for (const path of [
      "/consent",
      "/declaration",
      "/beta-consent",
      "/storage-consent",
      "/session/keep-alive",
    ]) {
      expect(Object.keys(doc.paths[path]!.post!.responses)).toContain("429");
    }
    expect(Object.keys(doc.paths["/session"]!.delete!.responses)).not.toContain("429");
    expect(FAMILY_API["/session"].DELETE.doc.success.schema).toBeDefined();
    expect(FAMILY_API["/session/finish"].POST.doc.success.status).toBe(202);
    expect(FAMILY_API["/uploads/{fileId}/complete"].POST.doc.gates).toBe("upload");
    expect(FAMILY_API["/uploads/{fileId}/password"].POST.doc.gates).toBe("upload");
  });
});

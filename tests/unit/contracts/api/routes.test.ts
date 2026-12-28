// C1 route handlers, called in-process with standard Requests (BR10.5, NFR7.5, NFR7.8,
// US7.5). Each implemented route: happy path plus at least two error cases.
import { readFile } from "node:fs/promises";
import path from "node:path";
import * as checklistRoute from "@/app/api/checklist/route";
import * as consentRoute from "@/app/api/consent/route";
import * as declarationRoute from "@/app/api/declaration/route";
import * as processingRoute from "@/app/api/processing/route";
import * as progressRoute from "@/app/api/progress/route";
import * as reportRoute from "@/app/api/report/route";
import * as finishRoute from "@/app/api/session/finish/route";
import * as sessionRoute from "@/app/api/session/route";
import { getContainer } from "@/contracts/standins/container";
import { FAMILY_API, type FamilyRoute } from "@/contracts/standins/familyApi";
import { STUB_RULE_LIBRARY_VERSION } from "@/contracts/standins/stubSnapshot";
import { apiEnv, call, cookieFrom, FOREIGN, jsonOf, settle, type ApiEnv } from "./helpers";
import { giveConsent, openSession, startSession, uploadFile } from "./journey";
import { TEXT_VERSIONS } from "@/text/catalogue";
import { sessionStateOf } from "../harness/standIns";

const CONSENT_VERSIONS = {
  noticeVersion: TEXT_VERSIONS.notice,
  consentWordingVersion: TEXT_VERSIONS.consentWording,
} as const;

const FIXTURES = path.resolve(__dirname, "../../../fixtures/synthetic");
const fixture = async (name: string) => new Uint8Array(await readFile(path.join(FIXTURES, name)));

let env: ApiEnv;
beforeEach(async () => {
  env = await apiEnv();
});
afterEach(async () => {
  await env.cleanup();
});

describe("POST and DELETE /api/session, POST /api/session/finish", () => {
  it("starts a session with 201 and the cookie, and keeps a live one with 200", async () => {
    const first = await call(sessionRoute.POST, "POST", "/session");
    expect(first.status).toBe(201);
    const cookie = cookieFrom(first);
    expect(cookie).toMatch(/^ses_[A-Za-z0-9_-]{22}$/);
    expect(await first.text()).toBe(""); // the session ID never appears in a body
    const again = await call(sessionRoute.POST, "POST", "/session", { cookie });
    expect(again.status).toBe(200);
    expect(again.headers.get("set-cookie")).toBeNull();
  });

  it("starts a new session when the cookie is for an ended session, and refuses a foreign origin", async () => {
    const cookie = await openSession();
    await call(sessionRoute.DELETE, "DELETE", "/session", { cookie });
    const fresh = await call(sessionRoute.POST, "POST", "/session", { cookie });
    expect(fresh.status).toBe(201);
    expect(cookieFrom(fresh)).not.toBe(cookie);
    const foreign = await call(sessionRoute.POST, "POST", "/session", { origin: FOREIGN });
    expect(foreign.status).toBe(403);
  });

  it("refuses an unknown body field on session start", async () => {
    const response = await call(sessionRoute.POST, "POST", "/session", {
      json: { sessionId: "x" },
    });
    expect(response.status).toBe(422);
  });

  it("discards everything: 202, the cookie cleared, and the old cookie refused afterwards", async () => {
    const cookie = await openSession();
    const response = await call(sessionRoute.DELETE, "DELETE", "/session", { cookie });
    expect(response.status).toBe(202);
    expect(response.headers.get("set-cookie")).toMatch(/hbc_session=;.*Max-Age=0/);
    const later = await call(consentRoute.POST, "POST", "/consent", {
      cookie,
      json: { noticeShown: true, processingConsent: true, ...CONSENT_VERSIONS },
    });
    expect(later.status).toBe(401);
    expect((await jsonOf(later)).code).toBe("SESSION_INVALID");
  });

  it("refuses discard and finish without a session, and with a foreign origin", async () => {
    expect((await call(sessionRoute.DELETE, "DELETE", "/session")).status).toBe(401);
    const cookie = await openSession();
    const foreign = await call(finishRoute.POST, "POST", "/session/finish", {
      cookie,
      origin: FOREIGN,
    });
    expect(foreign.status).toBe(403);
    expect((await call(finishRoute.POST, "POST", "/session/finish")).status).toBe(401);
  });

  it("finishes a session: 202, cookie cleared, session ended", async () => {
    const cookie = await openSession();
    const response = await call(finishRoute.POST, "POST", "/session/finish", { cookie });
    expect(response.status).toBe(202);
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
    expect(await sessionStateOf(getContainer(), cookie as never)).toBe("ENDED");
  });
});

describe("POST /api/consent and /api/declaration (US1.4 to US1.7)", () => {
  it("records consent with 204", async () => {
    const cookie = await startSession();
    const response = await call(consentRoute.POST, "POST", "/consent", {
      cookie,
      json: { noticeShown: true, processingConsent: true, ...CONSENT_VERSIONS },
    });
    expect(response.status).toBe(204);
  });

  it("refuses a consent body with a wrong type or an extra field, and a missing session", async () => {
    const cookie = await startSession();
    for (const json of [
      { noticeShown: "yes", processingConsent: true, ...CONSENT_VERSIONS },
      { noticeShown: true, processingConsent: true, ...CONSENT_VERSIONS, extra: 1 },
    ]) {
      const response = await call(consentRoute.POST, "POST", "/consent", { cookie, json });
      expect(response.status).toBe(422);
    }
    const none = await call(consentRoute.POST, "POST", "/consent", {
      json: { noticeShown: true, processingConsent: true, ...CONSENT_VERSIONS },
    });
    expect(none.status).toBe(401);
  });

  it("refuses declarations before consent with GATE_NOT_PASSED", async () => {
    const cookie = await startSession();
    const response = await call(declarationRoute.POST, "POST", "/declaration", {
      cookie,
      json: { relationship: "self", authorisedToShare: true },
    });
    expect(response.status).toBe(403);
    expect((await jsonOf(response)).code).toBe("GATE_NOT_PASSED");
  });

  it("answers a missing declaration with 422 VALIDATION_FAILED and the declaration text", async () => {
    const cookie = await startSession();
    await giveConsent(cookie);
    const response = await call(declarationRoute.POST, "POST", "/declaration", {
      cookie,
      json: { relationship: "spouse", authorisedToShare: true },
    });
    expect(response.status).toBe(422);
    const body = await jsonOf(response);
    expect(body.code).toBe("VALIDATION_FAILED");
    expect(String(body.message)).toMatch(/declarations/);
  });

  it("records complete declarations with 204 and refuses an unknown relationship", async () => {
    const cookie = await startSession();
    await giveConsent(cookie);
    const ok = await call(declarationRoute.POST, "POST", "/declaration", {
      cookie,
      json: {
        relationship: "parent",
        authorisedToShare: true,
        patientIsMinor: false,
        adultDeclaration: "patient-agrees",
      },
    });
    expect(ok.status).toBe(204);
    const bad = await call(declarationRoute.POST, "POST", "/declaration", {
      cookie,
      json: { relationship: "neighbour", authorisedToShare: true },
    });
    expect(bad.status).toBe(422);
  });
});

describe("processing, progress, report and checklist", () => {
  it("runs the skeleton journey: progress shows every step done and the report is ready", async () => {
    const cookie = await openSession();
    await uploadFile(cookie, await fixture("skeleton-bill.pdf"));
    const started = await call(processingRoute.POST, "POST", "/processing", { cookie });
    expect(started.status).toBe(202);
    await settle(cookie);
    const progress = await call(progressRoute.GET, "GET", "/progress", { cookie });
    expect(progress.status).toBe(200);
    expect(progress.headers.get("cache-control")).toBe("no-store");
    const body = await jsonOf(progress);
    expect(body).toMatchObject({ jobState: "completed", reportReady: true, failedPages: 0 });
    expect((body.steps as { state: string }[]).every((s) => s.state === "done")).toBe(true);

    // The real findings-report unit builds the report on every call (CN-19, NFR7.4).
    const response = await call(reportRoute.GET, "GET", "/report", { cookie });
    expect(response.headers.get("cache-control")).toBe("no-store");
    const report = await jsonOf(response);
    expect(report).toMatchObject({
      schemaVersion: 1,
      purpose: "full",
      versions: { ruleLibraryVersion: STUB_RULE_LIBRARY_VERSION },
    });
    expect(report.disputePack).toBeUndefined();
    const withPack = await jsonOf(
      await call(reportRoute.GET, "GET", "/report?disputePack=true", { cookie }),
    );
    expect(withPack.disputePack).toBeDefined();
    const unknown = await call(reportRoute.GET, "GET", "/report?disputePack=yes", { cookie });
    expect(unknown.status).toBe(422);
    // The original was deleted once read (US7.5, NFR8.3).
    expect(await env.leftovers()).toEqual(
      expect.not.arrayContaining([expect.stringMatching(/fil_/)]),
    );
  });

  it("marks a failed page and still deletes the original when reading fails (FR2.3)", async () => {
    const cookie = await openSession();
    await uploadFile(cookie, await fixture("skeleton-bill-fail.pdf"));
    await call(processingRoute.POST, "POST", "/processing", { cookie });
    await settle(cookie);
    const body = await jsonOf(await call(progressRoute.GET, "GET", "/progress", { cookie }));
    expect(body.failedPages).toBe(1);
    expect(body.reportReady).toBe(true);
    const files = (await env.leftovers()).filter((entry) => /fil_/.test(entry));
    expect(files).toEqual([]);
  });

  it("answers 404 for progress and the report before any job", async () => {
    const cookie = await openSession();
    const progress = await call(progressRoute.GET, "GET", "/progress", { cookie });
    expect(progress.status).toBe(404);
    const report = await call(reportRoute.GET, "GET", "/report", { cookie });
    expect(report.status).toBe(404);
    expect((await jsonOf(report)).code).toBe("NOT_FOUND");
  });

  it("answers 409 JOB_RUNNING for the report while the job runs (CN-19)", async () => {
    const cookie = await openSession();
    await uploadFile(cookie, await fixture("skeleton-bill.pdf"));
    const container = getContainer();
    const preparing = jest
      .spyOn(container.caseProcessing, "isPreparing")
      .mockResolvedValue({ ok: true, value: true });
    const report = await call(reportRoute.GET, "GET", "/report", { cookie });
    preparing.mockRestore();
    expect(report.status).toBe(409);
    expect((await jsonOf(report)).code).toBe("JOB_RUNNING");
  });

  it("enforces the gates on the server for processing, progress, report and checklist", async () => {
    const cookie = await startSession();
    await giveConsent(cookie); // declarations still missing
    for (const [handler, method, urlPath] of [
      [processingRoute.POST, "POST", "/processing"],
      [progressRoute.GET, "GET", "/progress"],
      [reportRoute.GET, "GET", "/report"],
      [checklistRoute.GET, "GET", "/checklist"],
    ] as const) {
      const response = await call(handler, method, urlPath, { cookie });
      expect(response.status).toBe(403);
    }
  });

  it("refuses processing without a session and from a foreign origin", async () => {
    expect((await call(processingRoute.POST, "POST", "/processing")).status).toBe(401);
    const cookie = await openSession();
    const foreign = await call(processingRoute.POST, "POST", "/processing", {
      cookie,
      origin: FOREIGN,
    });
    expect(foreign.status).toBe(403);
  });

  it("never counts GET /api/progress as activity (D-CD2)", async () => {
    const cookie = await openSession();
    const touch = jest.spyOn(getContainer().sessionPrivacy, "touchActivity");
    await call(progressRoute.GET, "GET", "/progress", { cookie });
    await call(reportRoute.GET, "GET", "/report", { cookie });
    expect(touch).not.toHaveBeenCalled();
  });

  it("returns the empty checklist, and refuses a checklist call with no session", async () => {
    const cookie = await openSession();
    const response = await call(checklistRoute.GET, "GET", "/checklist", { cookie });
    expect(await jsonOf(response)).toEqual({
      present: [],
      missing: [],
      optional: [],
      pagePrompts: [],
    });
    expect((await call(checklistRoute.GET, "GET", "/checklist")).status).toBe(401);
  });

  it("keeps two sessions apart: one session's report is not visible to another", async () => {
    const first = await openSession();
    await uploadFile(first, await fixture("skeleton-bill.pdf"));
    await call(processingRoute.POST, "POST", "/processing", { cookie: first });
    await settle(first);
    const second = await openSession();
    const report = await call(reportRoute.GET, "GET", "/report", { cookie: second });
    expect(report.status).toBe(404);
    expect((await jsonOf(report)).code).toBe("NOT_FOUND");
  });
});

describe("routes outside the skeleton (BR10.6)", () => {
  const notBuilt = Object.entries(FAMILY_API).flatMap(([routePath, methods]) =>
    Object.entries(methods as Record<string, FamilyRoute>)
      .filter(([, route]) => !route.doc.implemented)
      .map(([method, route]) => ({ routePath, method, route })),
  );

  it("lists the six C1 paths the skeleton does not build", () => {
    // feedback-insights built its three paths (rating, plan, insurance interest) in its plan Step 11;
    // document-intake built the bill stage in its plan Step 21, the type route in Step 35 and the
    // password route in Step 48; case-processing built /processing/retry in its plan Step 27;
    // session-privacy built keep-alive, status and storage-consent in its plan Step 26.
    expect(new Set(notBuilt.map((r) => r.routePath)).size).toBe(6);
  });

  it.each(notBuilt.map((r) => [`${r.method} ${r.routePath}`, r] as const))(
    "%s answers 500 INTERNAL with the catalogue text",
    async (_label, { routePath, method, route }) => {
      const cookie = await openSession();
      const params: Record<string, string> = {};
      if (routePath.includes("{fileId}")) params.fileId = `fil_${"A".repeat(22)}`;
      if (routePath.includes("{lineId}")) params.lineId = `lin_${"A".repeat(22)}`;
      if (routePath.includes("{findingId}")) params.findingId = `fnd_${"A".repeat(22)}`;
      if (routePath.includes("{letterType}")) params.letterType = "billing-query-list";
      const response = await call(route.handler, method, routePath, {
        cookie,
        params,
        json: method === "GET" ? undefined : { password: "made-up-password-123" },
      });
      expect(response.status).toBe(500);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const text = await response.text();
      expect(JSON.parse(text)).toEqual({ code: "INTERNAL", message: expect.any(String) });
      expect(text).not.toContain("made-up-password");
    },
  );
});

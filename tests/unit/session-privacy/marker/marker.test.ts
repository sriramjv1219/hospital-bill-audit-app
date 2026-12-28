// The marker test, in-memory form (code-generation Step 53; NFR8.2, NFR7.10, NFR20.2;
// security-design section 8). A session's ID, a declaration value and a synthetic bill marker are
// tracked through start, consent, upload, discard, an idle end, a failed owner and the operator
// commands. Afterwards none of them is in any log line, gauge, alert or error answer; the session
// ID appears only on the operator terminal's captured output. The two-process form, with the
// database server's own log, is tests/db/session-privacy/markerTwoProcess.test.ts. Synthetic data
// only.
import { readFile } from "node:fs/promises";
import path from "node:path";
import * as consentRoute from "@/app/api/consent/route";
import * as declarationRoute from "@/app/api/declaration/route";
import * as sessionRoute from "@/app/api/session/route";
import * as statusRoute from "@/app/api/session/status/route";
import * as uploadFileRoute from "@/app/api/uploads/[fileId]/route";
import * as completeRoute from "@/app/api/uploads/[fileId]/complete/route";
import * as uploadsRoute from "@/app/api/uploads/route";
import type { Result } from "@/contracts/types/errors";
import { fail, okVoid } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { CHUNK_SIZE } from "@/contracts/server/schemas/operations";
import { TEXT_VERSIONS } from "@/text/catalogue";
import { continueEndings } from "../../../../scripts/session-privacy/continue-endings";
import type { OperatorStreams } from "../../../../scripts/session-privacy/operator";
import { stuckEndings } from "../../../../scripts/session-privacy/stuck-endings";
import { apiEnv, call, cookieFrom, jsonOf, sha256, type ApiEnv } from "../../contracts/api/helpers";
import { setBillStage } from "../../contracts/api/journey";
import { captureLogs } from "../../contracts/harness/logCapture";
import { harness, settle, type Harness } from "../service/harness";

const S = 1_000;
const MIN = 60 * S;
const HOUR = 60 * MIN;

/** A fresh synthetic bill marker for this run; it appears in nothing the test commits. */
const MARKER = `MRK${newId("JobId").slice("job_".length, "job_".length + 12)}`;
/** The declaration values tracked: the least common relationship and adult declaration. */
const DECLARED = "authorised-representative";
const ADULT = "patient-cannot-decide";
const DECLARATION = {
  relationship: DECLARED,
  authorisedToShare: true,
  patientIsMinor: false,
  adultDeclaration: ADULT,
} as const;

const FIXTURES = path.resolve(__dirname, "../../../fixtures/synthetic");

function streams() {
  const out: string[] = [];
  const err: string[] = [];
  const s: OperatorStreams = { out: (t) => out.push(t), err: (t) => err.push(t) };
  return { s, out: () => out.join(""), err: () => err.join("") };
}

/** Every response body and header except the Set-Cookie header that carries the cookie by design. */
async function answerText(response: Response): Promise<string> {
  const headers = [...response.headers.entries()].filter(([name]) => name !== "set-cookie");
  return `${response.status} ${JSON.stringify(headers)} ${await response.clone().text()}`;
}

describe("the marker test, in-memory form, through the routes (NFR8.2)", () => {
  let env: ApiEnv;
  beforeEach(async () => (env = await apiEnv()));
  afterEach(async () => {
    jest.restoreAllMocks();
    await env.cleanup();
  });

  it("start, consent, a declaration, an upload and a discard leave the ID, the declaration and the marker in no log line or answer", async () => {
    const logs = captureLogs();
    const answers: string[] = [];
    try {
      const started = await call(sessionRoute.POST, "POST", "/session");
      const cookie = cookieFrom(started);
      expect(started.status).toBe(201);
      if (!cookie) throw new Error("no cookie");
      answers.push(await answerText(started));
      const consent = await call(consentRoute.POST, "POST", "/consent", {
        cookie,
        json: {
          noticeShown: true,
          processingConsent: true,
          noticeVersion: TEXT_VERSIONS.notice,
          consentWordingVersion: TEXT_VERSIONS.consentWording,
        },
      });
      expect(consent.status).toBe(204);
      answers.push(await answerText(consent));
      const declared = await call(declarationRoute.POST, "POST", "/declaration", {
        cookie,
        json: DECLARATION,
      });
      expect(declared.status).toBe(204);
      answers.push(await answerText(declared));
      // A declaration value refused is not echoed either.
      const refused = await call(declarationRoute.POST, "POST", "/declaration", {
        cookie,
        json: { ...DECLARATION, relationship: MARKER },
      });
      expect(refused.status).toBe(422);
      answers.push(await answerText(refused));

      // The synthetic bill, with the marker in its file name and after its end-of-file line.
      await setBillStage(cookie);
      const fixture = new Uint8Array(await readFile(path.join(FIXTURES, "skeleton-bill.pdf")));
      const bytes = new Uint8Array([...fixture, ...new TextEncoder().encode(`\n% ${MARKER}\n`)]);
      const announced = await call(uploadsRoute.POST, "POST", "/uploads", {
        cookie,
        json: {
          fileName: `${MARKER}.pdf`,
          sizeBytes: bytes.byteLength,
          sha256: sha256(bytes),
          mediaType: "application/pdf",
          groupingKey: "g1",
        },
      });
      expect(announced.status).toBe(201);
      answers.push(await answerText(announced));
      const fileId = String((await jsonOf(announced)).fileId);
      for (let offset = 0; offset < bytes.byteLength; offset += CHUNK_SIZE) {
        const sent = await call(uploadFileRoute.PATCH, "PATCH", `/uploads/${fileId}`, {
          cookie,
          params: { fileId },
          bytes: bytes.subarray(offset, offset + CHUNK_SIZE),
          headers: { "Upload-Offset": String(offset) },
        });
        expect(sent.status).toBe(204);
        answers.push(await answerText(sent));
      }
      const completed = await call(completeRoute.POST, "POST", `/uploads/${fileId}/complete`, {
        cookie,
        params: { fileId },
      });
      expect(completed.status).toBe(200);

      const discarded = await call(sessionRoute.DELETE, "DELETE", "/session", { cookie });
      expect(discarded.status).toBe(202);
      answers.push(await answerText(discarded));
      const after = await call(statusRoute.GET, "GET", "/session/status", { cookie });
      expect(after.status).toBe(401);
      answers.push(await answerText(after));
      await new Promise((r) => setTimeout(r, 50));

      expect(logs.lines().length).toBeGreaterThan(5);
      const written = logs.raw();
      const said = answers.join("\n");
      for (const tracked of [cookie, DECLARED, ADULT, MARKER]) {
        expect(written).not.toContain(tracked);
        expect(said).not.toContain(tracked);
      }
      expect(await env.leftovers()).toEqual([]);
    } finally {
      logs.stop();
    }
  });
});

describe("the marker test, in-memory form, an idle end, a failed owner and the operator commands (NFR8.2, NFR7.10)", () => {
  let h: Harness;
  afterEach(() => h?.stop());

  it("leaves the ID, the declaration and the marker in no log line, gauge, alert or error; the ID only on the operator's terminal", async () => {
    h = harness();
    const service = h.unit.service;
    const results: Result<unknown>[] = [];
    const sessionId = await h.start();
    results.push(
      await service.recordConsent({
        sessionId,
        noticeShown: true,
        processingConsent: true,
        noticeVersion: "notice-v1",
        consentWordingVersion: "consent-v1",
      }),
    );
    results.push(await service.recordDeclaration({ sessionId, ...DECLARATION }));
    results.push(await service.recordStorageConsent({ sessionId, keep: true }));
    // The owners hand the marker and the session ID back in every free-text place they have.
    const loud = <T>() =>
      Promise.resolve(
        fail("STORE_FAILED", `${MARKER} could not delete ${sessionId} (${DECLARED})`) as Result<T>,
      );
    h.stubs.owners["findings-report"].behaviour = () => loud();
    h.stubs.storeRecord.behaviour = () => loud();
    h.stubs.cancel.behaviour = (call) => (call === 1 ? loud() : Promise.resolve(okVoid()));

    // The idle end: 31 minutes without activity, then the sweep's runs (marking, slots, counters).
    h.jump(31 * MIN);
    const sweepReports = [];
    for (let run = 0; run < 3; run += 1) {
      const report = await settle(h, service.idleSweep.run(), 120 * S);
      sweepReports.push(report);
      await h.advance(70 * S);
    }
    const view = await h.memory.readSession(sessionId);
    expect(view.ok && view.value?.session.state).toBe("ENDING");
    expect(h.stubs.owners["findings-report"].calls).toBeGreaterThan(0);
    expect(h.events()).toContain("session-privacy.ending");
    results.push(await service.resolveSession({ cookieValue: sessionId }));
    results.push(await service.touchActivity(sessionId));

    // The operator commands, an hour and more later.
    h.jump(2 * HOUR);
    const listing = streams();
    expect(
      await stuckEndings([], {
        store: h.memory,
        now: () => Date.now(),
        streams: listing.s,
        isTTY: true,
      }),
    ).toBe(0);
    const continued = streams();
    await settle(h, continueEndings([sessionId], { unit: h.unit, streams: continued.s }), 120 * S);
    const refused = streams();
    await continueEndings([MARKER], { unit: h.unit, streams: refused.s });

    // The session ID is on the operator's terminal, and only there.
    expect(listing.out()).toContain(sessionId);
    const written = h.logs.raw();
    expect(h.logs.lines().length).toBeGreaterThan(10);
    expect(h.logs.alerts().map((a) => a.event)).toEqual(
      expect.arrayContaining(["alert.job-cancel-failed", "alert.consented-record-dropped"]),
    );
    const errors = JSON.stringify(results.filter((r) => !r.ok));
    const reports = JSON.stringify(sweepReports);
    const terminalErrors = listing.err() + continued.err() + refused.err();
    for (const tracked of [sessionId, DECLARED, ADULT, MARKER]) {
      expect(written).not.toContain(tracked);
      expect(errors).not.toContain(tracked);
      expect(reports).not.toContain(tracked);
      expect(terminalErrors).not.toContain(tracked);
    }
    for (const tracked of [DECLARED, ADULT, MARKER]) {
      expect(listing.out()).not.toContain(tracked);
      expect(continued.out()).not.toContain(tracked);
    }
  });
});

// case-processing code-generation Step 28: the three C1 processing routes and the CN-CP6 follow-ups
// of the change routes, called in-process through the real `app/api` route modules on the container
// with the real unit (C1; NFR7.3, NFR7.4, NFR13.1; D-CD8; security-design section 2; CN-CP4,
// CN-CP6). Synthetic bills from `fixtures/synthetic` only.
import { readFile } from "node:fs/promises";
import path from "node:path";
import * as billStageRoute from "@/app/api/case/bill-stage/route";
import * as processingRoute from "@/app/api/processing/route";
import * as retryRoute from "@/app/api/processing/retry/route";
import * as progressRoute from "@/app/api/progress/route";
import * as uploadFileRoute from "@/app/api/uploads/[fileId]/route";
import * as passwordRoute from "@/app/api/uploads/[fileId]/password/route";
import * as typeRoute from "@/app/api/uploads/[fileId]/type/route";
import type { SessionId } from "@/contracts/types/ids";
import { fail, okVoid } from "@/contracts/server/errors/result";
import { getContainer } from "@/contracts/standins/container";
import { apiEnv, call, FOREIGN, jsonOf, settle, type ApiEnv } from "../../contracts/api/helpers";
import { openSession, uploadFile } from "../../contracts/api/journey";

const FIXTURES = path.resolve(__dirname, "../../../fixtures/synthetic");
const fixture = async (name: string) => new Uint8Array(await readFile(path.join(FIXTURES, name)));

let env: ApiEnv;
beforeEach(async () => {
  env = await apiEnv();
});
afterEach(async () => {
  jest.restoreAllMocks();
  await env.cleanup();
});

const start = (cookie?: string, origin?: string | null) =>
  call(processingRoute.POST, "POST", "/processing", {
    ...(cookie ? { cookie } : {}),
    ...(origin !== undefined ? { origin } : {}),
  });
const retry = (cookie?: string, origin?: string | null) =>
  call(retryRoute.POST, "POST", "/processing/retry", {
    ...(cookie ? { cookie } : {}),
    ...(origin !== undefined ? { origin } : {}),
  });
const progress = (cookie?: string, origin?: string | null) =>
  call(progressRoute.GET, "GET", "/progress", {
    ...(cookie ? { cookie } : {}),
    ...(origin !== undefined ? { origin } : {}),
  });

/** The session's jobs as the store holds them (the cookie value is the session ID). */
async function jobsOf(cookie: string) {
  const view = await getContainer().caseProcessing.store.readSession(cookie as SessionId);
  if (!view.ok) throw new Error("store failed");
  return view.value.jobs;
}

/** A session with one synthetic bill uploaded and its first run completed. */
async function processed(): Promise<{ cookie: string; fileId: string }> {
  const cookie = await openSession();
  const fileId = await uploadFile(cookie, await fixture("skeleton-bill.pdf"));
  expect((await start(cookie)).status).toBe(202);
  await settle(cookie);
  return { cookie, fileId };
}

describe("the processing routes", () => {
  it("refuses a foreign Origin on both POST routes with 403, and not on GET /progress (D-CD8)", async () => {
    const cookie = await openSession();
    for (const response of [await start(cookie, FOREIGN), await retry(cookie, FOREIGN)]) {
      expect(response.status).toBe(403);
      expect((await jsonOf(response)).code).toBe("ORIGIN_REJECTED");
    }
    expect((await progress(cookie, FOREIGN)).status).toBe(404);
    expect(await jobsOf(cookie)).toHaveLength(0);
  });

  it("answers 401 SESSION_INVALID without a session on all three routes", async () => {
    for (const response of [await start(), await retry(), await progress()]) {
      expect(response.status).toBe(401);
      expect((await jsonOf(response)).code).toBe("SESSION_INVALID");
    }
  });

  it("starts the first run with an empty 202 and runs it to the report", async () => {
    const cookie = await openSession();
    await uploadFile(cookie, await fixture("skeleton-bill.pdf"));
    const started = await start(cookie);
    expect(started.status).toBe(202);
    expect(await started.text()).toBe("");
    expect(started.headers.get("cache-control")).toBe("no-store");
    await settle(cookie);
    const shown = await progress(cookie);
    expect(shown.status).toBe(200);
    expect(await jsonOf(shown)).toMatchObject({ jobState: "completed", reportReady: true });
  });

  it("answers 409 JOB_RUNNING for a second first start while the job is queued or running", async () => {
    const cookie = await openSession();
    await uploadFile(cookie, await fixture("skeleton-bill.pdf"));
    expect((await start(cookie)).status).toBe(202);
    const again = await start(cookie);
    expect(again.status).toBe(409);
    expect((await jsonOf(again)).code).toBe("JOB_RUNNING");
    await settle(cookie);
  });

  it("answers 422 VALIDATION_FAILED when there is nothing to read", async () => {
    const cookie = await openSession();
    const response = await start(cookie);
    expect(response.status).toBe(422);
    const body = await jsonOf(response);
    expect(body.code).toBe("VALIDATION_FAILED");
    expect(body).not.toHaveProperty("reason");
  });

  it("answers 503 STORE_UNAVAILABLE when the store is down, with the safe message only (NFR13.1)", async () => {
    const cookie = await openSession();
    jest
      .spyOn(getContainer().caseProcessing, "startJob")
      .mockResolvedValue(fail("STORE_UNAVAILABLE", "synthetic internal detail"));
    const response = await start(cookie);
    expect(response.status).toBe(503);
    const text = await response.text();
    expect(text).not.toContain("synthetic internal detail");
    expect(JSON.parse(text).code).toBe("STORE_UNAVAILABLE");
  });

  it("answers retry 404 with no job and 422 'nothing to retry' after a completed job", async () => {
    const cookie = await openSession();
    const none = await retry(cookie);
    expect(none.status).toBe(404);
    expect(none.headers.get("cache-control")).toBe("no-store");
    const done = await processed();
    const nothing = await retry(done.cookie);
    expect(nothing.status).toBe(422);
    expect((await jsonOf(nothing)).code).toBe("VALIDATION_FAILED");
  });

  it("retries a failed job from its failed step with 202, and it completes (FR7.3)", async () => {
    const cookie = await openSession();
    await uploadFile(cookie, await fixture("skeleton-bill.pdf"));
    jest
      .spyOn(getContainer().billAnalysis, "runChecks")
      .mockResolvedValueOnce(fail("INTERNAL", "synthetic"));
    await start(cookie);
    await settle(cookie);
    expect(await jsonOf(await progress(cookie))).toMatchObject({ jobState: "failed" });
    const retried = await retry(cookie);
    expect(retried.status).toBe(202);
    expect(await retried.text()).toBe("");
    await settle(cookie);
    const jobs = await jobsOf(cookie);
    expect(jobs.map((j) => [j.kind, j.fromStep, j.state])).toEqual([
      ["first", "read", "failed"],
      ["retry", "checks", "completed"],
    ]);
  });

  it("answers 429 RATE_LIMITED at the 31st POST of the two routes together in a minute", async () => {
    const cookie = await openSession();
    for (let i = 0; i < 15; i += 1) {
      expect((await retry(cookie)).status).toBe(404);
      expect((await start(cookie)).status).toBe(422);
    }
    const limited = await start(cookie);
    expect(limited.status).toBe(429);
    expect((await jsonOf(limited)).code).toBe("RATE_LIMITED");
    expect(limited.headers.get("cache-control")).toBe("no-store");
    expect((await retry(cookie)).status).toBe(429);
  });

  it("answers 429 at the 61st progress call in a minute, counted apart from the POST routes", async () => {
    const cookie = await openSession();
    for (let i = 0; i < 60; i += 1) expect((await progress(cookie)).status).toBe(404);
    expect((await progress(cookie)).status).toBe(429);
    expect((await retry(cookie)).status).toBe(404);
  });

  it("counts per session: another session is not limited", async () => {
    const first = await openSession();
    const second = await openSession();
    for (let i = 0; i < 30; i += 1) await retry(first);
    expect((await retry(first)).status).toBe(429);
    expect((await retry(second)).status).toBe(404);
  });

  it("does not rate-count the change routes' follow-ups", async () => {
    const { cookie } = await processed();
    // processed() made one start; 28 retries bring the count to 29.
    for (let i = 0; i < 28; i += 1) await retry(cookie);
    const changed = await call(billStageRoute.PUT, "PUT", "/case/bill-stage", {
      cookie,
      json: { billStage: "already-paid" },
    });
    expect(changed.status).toBe(204);
    await settle(cookie);
    // One start left this minute: the follow-up did not use it.
    expect((await retry(cookie)).status).toBe(422);
    expect((await retry(cookie)).status).toBe(429);
  });
});

describe("CN-CP6 follow-ups of the change routes", () => {
  it("queues nothing before processing has started (NFR3.6)", async () => {
    const cookie = await openSession();
    const fileId = await uploadFile(cookie, await fixture("skeleton-bill.pdf"));
    await call(typeRoute.PUT, "PUT", `/uploads/${fileId}/type`, {
      cookie,
      params: { fileId },
      json: { documentType: "final-bill" },
    });
    expect(await jobsOf(cookie)).toHaveLength(0);
    expect((await progress(cookie)).status).toBe(404);
  });

  it("reads only an added file once processing has started", async () => {
    const { cookie, fileId } = await processed();
    const added = await uploadFile(cookie, await fixture("skeleton-bill-fail.pdf"));
    await settle(cookie);
    const jobs = await jobsOf(cookie);
    // The upload helper answers the bill stage again first, which rebuilds from the bill model.
    expect(jobs.map((j) => [j.kind, j.fromStep])).toEqual([
      ["first", "read"],
      ["follow-up", "bill-model"],
      ["follow-up", "read"],
    ]);
    const read = jobs[2]!;
    expect(read).toMatchObject({ state: "completed", onlyFileIds: [added], runFileIds: [added] });
    expect(read.runFileIds).not.toContain(fileId);
  });

  it("rebuilds from the bill model after a bill-stage change", async () => {
    const { cookie } = await processed();
    const changed = await call(billStageRoute.PUT, "PUT", "/case/bill-stage", {
      cookie,
      json: { billStage: "already-paid" },
    });
    expect(changed.status).toBe(204);
    await settle(cookie);
    expect((await jobsOf(cookie))[1]).toMatchObject({ fromStep: "bill-model", state: "completed" });
  });

  it("rebuilds from the bill model after a document-type change", async () => {
    const { cookie, fileId } = await processed();
    const changed = await call(typeRoute.PUT, "PUT", `/uploads/${fileId}/type`, {
      cookie,
      params: { fileId },
      json: { documentType: "interim-bill" },
    });
    expect(changed.status).toBe(204);
    await settle(cookie);
    expect((await jobsOf(cookie))[1]).toMatchObject({ fromStep: "bill-model", state: "completed" });
  });

  it("rebuilds from the bill model after a file is removed", async () => {
    const { cookie } = await processed();
    const added = await uploadFile(cookie, await fixture("skeleton-bill-fail.pdf"));
    await settle(cookie);
    const removed = await call(uploadFileRoute.DELETE, "DELETE", `/uploads/${added}`, {
      cookie,
      params: { fileId: added },
    });
    expect(removed.status).toBe(204);
    await settle(cookie);
    const jobs = await jobsOf(cookie);
    expect(jobs.at(-1)).toMatchObject({ fromStep: "bill-model", state: "completed" });
  });

  it("reads the unlocked file after a password unlock", async () => {
    const { cookie, fileId } = await processed();
    jest.spyOn(getContainer().documentIntake, "unlockPdf").mockResolvedValue(okVoid());
    // The fixture is not protected and is read already, so the queued run is only observed here.
    const startJob = jest
      .spyOn(getContainer().caseProcessing, "startJob")
      .mockResolvedValue({ ok: true, value: { jobId: "job_AAAAAAAAAAAAAAAAAAAAAA" as never } });
    const unlocked = await call(passwordRoute.POST, "POST", `/uploads/${fileId}/password`, {
      cookie,
      params: { fileId },
      json: { password: "synthetic-password" },
    });
    expect(unlocked.status).toBe(204);
    expect(startJob).toHaveBeenCalledWith({ sessionId: cookie, from: "read", onlyFileId: fileId });
  });

  it("answers a failed follow-up's code and keeps the change", async () => {
    const { cookie } = await processed();
    jest
      .spyOn(getContainer().caseProcessing, "startJob")
      .mockResolvedValue(fail("STORE_UNAVAILABLE", "synthetic"));
    const changed = await call(billStageRoute.PUT, "PUT", "/case/bill-stage", {
      cookie,
      json: { billStage: "still-in-hospital" },
    });
    expect(changed.status).toBe(503);
    expect((await jsonOf(changed)).code).toBe("STORE_UNAVAILABLE");
    const inputs = await getContainer().documentIntake.billModelInputs(cookie as SessionId);
    expect(inputs.ok && inputs.value.billStage).toBe("still-in-hospital");
  });
});

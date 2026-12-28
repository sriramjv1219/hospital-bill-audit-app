// The skeleton screens' client logic: API calls, form checks, chunked upload with resume,
// checksum and progress polling (plan Step 15). Every file is made-up bytes.
import { createHash, subtle as nodeSubtle } from "node:crypto";
import { api, type ApiResult, type FetchLike } from "@/app/_skeleton/api";
import {
  consentBody,
  consentProblems,
  declarationBody,
  declarationProblems,
  needsAdultDeclaration,
  withAdultDeclaration,
  adultDeclarationLabel,
  type DeclarationAnswers,
} from "@/app/_skeleton/forms";
import { isFinished, startPolling, type ProgressView } from "@/app/_skeleton/progress";
import {
  announcedName,
  chunkRanges,
  CHUNK_SIZE,
  MAX_RESYNCS,
  mediaTypeOf,
  sha256Hex,
  uploadFile,
  type ApiCall,
  type UploadSource,
} from "@/app/_skeleton/upload";
import { TEXT, TEXT_VERSIONS } from "@/text/catalogue";

const subtle = nodeSubtle as unknown as SubtleCrypto;

function fakeResponse(status: number, body?: unknown, headers: Record<string, string> = {}) {
  const all = new Headers(headers);
  if (body !== undefined) all.set("content-type", "application/json");
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: all,
    json: async () => {
      if (typeof body === "string") throw new SyntaxError("not json");
      return body;
    },
  } as unknown as Response;
}

describe("api()", () => {
  it("calls /api with no-store and same-origin credentials and parses JSON", async () => {
    const fetchImpl = jest.fn<ReturnType<FetchLike>, Parameters<FetchLike>>(async () =>
      fakeResponse(201, { fileId: "fil_x" }),
    );
    const result = await api("POST", "/uploads", { json: { a: 1 } }, fetchImpl);
    expect(result).toMatchObject({ ok: true, status: 201, data: { fileId: "fil_x" } });
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("/api/uploads");
    expect(init).toMatchObject({ method: "POST", cache: "no-store", credentials: "same-origin" });
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe("application/json");
  });

  it("sends bytes as application/octet-stream and gives undefined data for an empty reply", async () => {
    const fetchImpl = jest.fn<ReturnType<FetchLike>, Parameters<FetchLike>>(async () =>
      fakeResponse(204),
    );
    const result = await api("PATCH", "/uploads/f", { bytes: new Uint8Array(3) }, fetchImpl);
    expect(result.ok && result.data).toBeUndefined();
    const init = fetchImpl.mock.calls[0][1];
    expect((init.headers as Record<string, string>)["Content-Type"]).toBe(
      "application/octet-stream",
    );
  });

  it("chooses the message from the catalogue by code, never the server's text", async () => {
    const fetchImpl: FetchLike = async () =>
      fakeResponse(409, { code: "LIMIT_FILES", message: "raw server text", limit: 20 });
    const result = await api("POST", "/uploads", {}, fetchImpl);
    expect(result).toEqual({
      ok: false,
      status: 409,
      code: "LIMIT_FILES",
      message: TEXT["error.limit-files"],
      limit: 20,
    });
  });

  it("treats an unreadable error body, an unknown code and a network failure as INTERNAL", async () => {
    const bad = await api("GET", "/x", {}, async () => fakeResponse(500, "<html>"));
    expect(!bad.ok && bad.code).toBe("INTERNAL");
    const unknown = await api("GET", "/x", {}, async () => fakeResponse(500, { code: 42 }));
    expect(!unknown.ok && unknown.code).toBe("INTERNAL");
    const newCode = await api("GET", "/x", {}, async () => fakeResponse(500, { code: "NEW" }));
    expect(!newCode.ok && newCode.message).toBe(TEXT["error.internal"]);
    const offline = await api("GET", "/x", {}, async () => {
      throw new TypeError("offline");
    });
    expect(offline).toMatchObject({ ok: false, status: 0, code: "INTERNAL" });
  });

  it("treats a success with an unreadable JSON body as INTERNAL", async () => {
    const result = await api("GET", "/x", {}, async () => fakeResponse(200, "broken"));
    expect(!result.ok && result.code).toBe("INTERNAL");
  });
});

describe("start-screen checks", () => {
  const base: DeclarationAnswers = {
    relationship: "self",
    authorisedToShare: true,
    patientIsMinor: false,
    guardianDeclared: false,
    adultDeclaration: [],
  };

  it("needs both the notice and the processing consent", () => {
    expect(consentProblems({ noticeShown: false, processingConsent: false })).toEqual([
      "start.need-notice",
      "start.need-consent",
    ]);
    expect(consentProblems({ noticeShown: true, processingConsent: true })).toEqual([]);
  });

  it("needs authority to share, a guardian for a minor, and exactly one adult declaration for someone else", () => {
    expect(declarationProblems(base)).toEqual([]);
    expect(declarationProblems({ ...base, authorisedToShare: false })).toEqual([
      "start.need-authorised",
    ]);
    // "Mine" never asks the age or the guardian (BR3.2).
    expect(declarationProblems({ ...base, patientIsMinor: true })).toEqual([]);
    expect(declarationProblems({ ...base, relationship: "parent", patientIsMinor: true })).toEqual([
      "start.need-guardian",
    ]);
    const parent = { ...base, relationship: "parent" as const };
    expect(declarationProblems(parent)).toEqual(["start.need-adult-declaration"]);
    const one = withAdultDeclaration(parent, "patient-has-passed-away", true);
    expect(declarationProblems(one)).toEqual([]);
    const two = withAdultDeclaration(one, "patient-agrees", true);
    expect(declarationProblems(two)).toEqual(["start.one-adult-declaration"]);
    expect(declarationProblems(withAdultDeclaration(two, "patient-agrees", false))).toEqual([]);
  });

  it("sends only the fields of the chosen declaration path (CN-SP3)", () => {
    expect(declarationBody(base)).toEqual({ relationship: "self", authorisedToShare: true });
    expect(
      declarationBody({
        ...base,
        relationship: "parent",
        patientIsMinor: true,
        guardianDeclared: true,
        adultDeclaration: ["patient-agrees"],
      }),
    ).toEqual({
      relationship: "parent",
      authorisedToShare: true,
      patientIsMinor: true,
      guardianDeclared: true,
    });
    const spouse = withAdultDeclaration(
      { ...base, relationship: "spouse" as const },
      "patient-agrees",
      true,
    );
    expect(needsAdultDeclaration(spouse)).toBe(true);
    expect(declarationBody(spouse)).toEqual({
      relationship: "spouse",
      authorisedToShare: true,
      patientIsMinor: false,
      adultDeclaration: "patient-agrees",
    });
    for (const value of ["patient-cannot-decide", "patient-has-passed-away"] as const) {
      const chosen = withAdultDeclaration({ ...spouse, adultDeclaration: [] }, value, true);
      expect(declarationBody(chosen).adultDeclaration).toBe(value);
    }
    expect(declarationBody({ ...base, relationship: "parent" })).toEqual({
      relationship: "parent",
      authorisedToShare: true,
      patientIsMinor: false,
    });
  });

  it("labels the passed-away declaration with the relationship and none of the banned words (BR3.6)", () => {
    expect(adultDeclarationLabel("patient-has-passed-away", "parent")).toBe(
      "start.adult.passed-away.parent",
    );
    expect(adultDeclarationLabel("patient-agrees", "parent")).toBe("start.adult.patient-agrees");
  });

  it("sends the consent answers with the version IDs of the texts shown (CN-SP4)", () => {
    expect(consentBody({ noticeShown: true, processingConsent: false })).toEqual({
      noticeShown: true,
      processingConsent: false,
      noticeVersion: TEXT_VERSIONS.notice,
      consentWordingVersion: TEXT_VERSIONS.consentWording,
    });
  });
});

function source(bytes: Uint8Array, name = "bill.pdf", type = "application/pdf"): UploadSource {
  return {
    name,
    type,
    size: bytes.byteLength,
    arrayBuffer: async () => bytes.slice().buffer as ArrayBuffer,
  };
}

/** A fake server for the upload protocol, keeping the received bytes per file. */
function fakeServer(
  options: { chunkSize?: number; mismatchAt?: number[]; failComplete?: boolean } = {},
) {
  let received = new Uint8Array();
  let announcedSha = "";
  const mismatches = [...(options.mismatchAt ?? [])];
  const calls: string[] = [];
  const call: ApiCall = async <T>(
    method: string,
    path: string,
    request: { json?: unknown; bytes?: Uint8Array; headers?: Record<string, string> } = {},
  ) => {
    calls.push(`${method} ${path}`);
    const okResult = (status: number, data?: unknown, headers: Record<string, string> = {}) =>
      ({ ok: true, status, data, headers: new Headers(headers) }) as ApiResult<T>;
    const failure = (status: number, code: string) =>
      ({ ok: false, status, code, message: code }) as ApiResult<T>;
    if (method === "POST" && path === "/uploads") {
      announcedSha = (request.json as { sha256: string }).sha256;
      return okResult(201, { fileId: "fil_test", chunkSize: options.chunkSize ?? CHUNK_SIZE });
    }
    if (method === "PATCH") {
      const offset = Number(request.headers?.["Upload-Offset"]);
      if (mismatches[0] === offset) {
        mismatches.shift();
        return failure(409, "UPLOAD_OFFSET_MISMATCH");
      }
      if (offset !== received.byteLength) return failure(409, "UPLOAD_OFFSET_MISMATCH");
      const next = new Uint8Array(received.byteLength + request.bytes!.byteLength);
      next.set(received);
      next.set(request.bytes!, received.byteLength);
      received = next;
      return okResult(204);
    }
    if (method === "HEAD")
      return okResult(200, undefined, { "Upload-Offset": String(received.byteLength) });
    if (path.endsWith("/complete")) {
      const digest = createHash("sha256").update(received).digest("hex");
      if (options.failComplete || digest !== announcedSha) return failure(422, "CHECKSUM_MISMATCH");
      return okResult(200);
    }
    return failure(500, "INTERNAL");
  };
  return { call, calls, received: () => received };
}

const madeUp = (size: number) => new Uint8Array(size).map((_, i) => (i * 7 + 3) % 256);

describe("chunked upload", () => {
  it("splits a file into 4 MiB ranges", () => {
    expect(chunkRanges(0)).toEqual([]);
    expect(chunkRanges(CHUNK_SIZE)).toEqual([[0, CHUNK_SIZE]]);
    expect(chunkRanges(CHUNK_SIZE + 1)).toEqual([
      [0, CHUNK_SIZE],
      [CHUNK_SIZE, CHUNK_SIZE + 1],
    ]);
  });

  it("computes the SHA-256 the server checks", async () => {
    const bytes = madeUp(1000);
    expect(await sha256Hex(bytes, subtle)).toBe(createHash("sha256").update(bytes).digest("hex"));
  });

  it("announces a safe media type and file name", () => {
    expect(mediaTypeOf(source(new Uint8Array(1), "a.pdf", "application/pdf"))).toBe(
      "application/pdf",
    );
    expect(mediaTypeOf(source(new Uint8Array(1), "a", ""))).toBe("application/octet-stream");
    expect(announcedName(source(new Uint8Array(1), "  "))).toBe("document");
    expect(announcedName(source(new Uint8Array(1), "x".repeat(300)))).toHaveLength(255);
  });

  it("sends every chunk at the right offset, reports progress and completes", async () => {
    const server = fakeServer({ chunkSize: 4 });
    const bytes = madeUp(10);
    const progress: number[] = [];
    const outcome = await uploadFile(source(bytes), server.call, (f) => progress.push(f), subtle);
    expect(outcome).toEqual({ ok: true, fileId: "fil_test" });
    expect(server.received()).toEqual(bytes);
    expect(progress).toEqual([0.4, 0.8, 1]);
    expect(server.calls.filter((c) => c.startsWith("PATCH"))).toHaveLength(3);
  });

  it("asks for the offset after a mismatch and resumes from it", async () => {
    const server = fakeServer({ chunkSize: 4, mismatchAt: [4] });
    const bytes = madeUp(10);
    const outcome = await uploadFile(source(bytes), server.call, undefined, subtle);
    expect(outcome.ok).toBe(true);
    expect(server.calls).toContain("HEAD /uploads/fil_test");
    expect(server.received()).toEqual(bytes);
  });

  it("gives up after too many mismatches in a row", async () => {
    const server = fakeServer({ chunkSize: 4, mismatchAt: Array(MAX_RESYNCS + 1).fill(0) });
    const outcome = await uploadFile(source(madeUp(10)), server.call, undefined, subtle);
    expect(!outcome.ok && outcome.code).toBe("UPLOAD_OFFSET_MISMATCH");
  });

  it("returns the failure when completion is refused or announce fails", async () => {
    const refused = await uploadFile(
      source(madeUp(5)),
      fakeServer({ failComplete: true }).call,
      undefined,
      subtle,
    );
    expect(!refused.ok && refused.code).toBe("CHECKSUM_MISMATCH");
    const limit: ApiCall = async <T>() =>
      ({ ok: false, status: 409, code: "LIMIT_FILES", message: "m", limit: 20 }) as ApiResult<T>;
    const outcome = await uploadFile(source(madeUp(5)), limit, undefined, subtle);
    expect(outcome).toMatchObject({ ok: false, code: "LIMIT_FILES", limit: 20 });
  });
});

describe("progress polling (D-CD2)", () => {
  const view = (patch: Partial<ProgressView> = {}): ProgressView => ({
    jobState: "running",
    steps: [{ step: "read", state: "running" }],
    reportReady: false,
    firstLookReady: false,
    tooLong: false,
    failedPages: 0,
    ...patch,
  });
  const success = (data: ProgressView): ApiResult<ProgressView> => ({
    ok: true,
    status: 200,
    data,
    headers: new Headers(),
  });

  function harness(replies: ApiResult<ProgressView>[]) {
    const scheduled: { run: () => void; ms: number }[] = [];
    const seen: ProgressView[] = [];
    const errors: string[] = [];
    const fetchProgress = jest.fn(async () => replies.shift() ?? success(view()));
    const stop = startPolling({
      fetchProgress,
      onProgress: (p) => seen.push(p),
      onError: (f) => errors.push(f.code),
      schedule: (run, ms) => scheduled.push({ run, ms }),
      cancelSchedule: () => undefined,
    });
    const flush = () => new Promise((resolve) => setImmediate(resolve));
    return { scheduled, seen, errors, fetchProgress, stop, flush };
  }

  it("polls at once, then every 3 seconds, and stops when the report is ready", async () => {
    const h = harness([
      success(view()),
      success(view({ reportReady: true, jobState: "completed" })),
    ]);
    await h.flush();
    expect(h.fetchProgress).toHaveBeenCalledTimes(1);
    expect(h.scheduled[0].ms).toBe(3000);
    h.scheduled[0].run();
    await h.flush();
    expect(h.seen.map((p) => p.reportReady)).toEqual([false, true]);
    expect(h.scheduled).toHaveLength(1);
  });

  it("stops when the job has ended without a report", async () => {
    const h = harness([success(view({ jobState: "failed" }))]);
    await h.flush();
    expect(h.scheduled).toHaveLength(0);
    expect(isFinished(view({ jobState: "cancelled" }))).toBe(true);
    expect(isFinished(view())).toBe(false);
  });

  it("stops and reports the failure when a call fails", async () => {
    const h = harness([{ ok: false, status: 401, code: "SESSION_INVALID", message: "m" }]);
    await h.flush();
    expect(h.errors).toEqual(["SESSION_INVALID"]);
    expect(h.scheduled).toHaveLength(0);
  });

  it("makes no call after stop", async () => {
    const h = harness([success(view())]);
    await h.flush();
    h.stop();
    h.scheduled[0].run();
    await h.flush();
    expect(h.fetchProgress).toHaveBeenCalledTimes(1);
  });
});

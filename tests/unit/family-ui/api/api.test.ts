// family-ui code generation Step 13 (NFR7.2, NFR7.5, NFR7.7, NFR3.1; BR1.4; security design
// sections 6 and 15): the one API client, against a recording fake fetch. Synthetic values only.
import { api, isApiPath, REQUEST_TIMEOUT_MS, setUnauthorisedHook } from "@/units/family-ui/api/api";
import { FamilyError } from "@/units/family-ui/api/errors";

const CANARY = "Synthetic Canary Hospital 4471";

interface Sent {
  readonly url: string;
  readonly init: RequestInit;
}

let sent: Sent[];
let fetchSpy: jest.SpyInstance;

function answer(status: number, body?: unknown) {
  fetchSpy.mockImplementation(async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    const text = body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body);
    return new Response(status === 204 ? null : text, { status });
  });
}

function setOnline(value: boolean) {
  Object.defineProperty(globalThis.navigator, "onLine", { value, configurable: true });
}

const isCount = (v: unknown): v is { count: number } =>
  typeof v === "object" && v !== null && typeof (v as { count?: unknown }).count === "number";

beforeEach(() => {
  sent = [];
  fetchSpy = jest.spyOn(globalThis, "fetch");
  setOnline(true);
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

async function failure(promise: Promise<unknown>): Promise<FamilyError> {
  try {
    await promise;
  } catch (error) {
    expect(error).toBeInstanceOf(FamilyError);
    return error as FamilyError;
  }
  throw new Error("expected the call to fail");
}

describe("api()", () => {
  it.each([
    ["an absolute URL", "https://attacker.example/api/case"],
    ["a protocol-relative URL", "//attacker.example/api/case"],
    ["a path outside /api/", "/internal/api/x"],
    ["a path climbing out of /api/", "/api/../internal"],
    ["a backslash path", "/api\\..\\x"],
  ])("refuses %s before sending anything", async (_label, path) => {
    answer(200, {});
    await expect(api("GET", path)).rejects.toThrow("relative /api/ path");
    expect(sent).toHaveLength(0);
    expect(isApiPath(path)).toBe(false);
  });

  it("sends same-origin, no-store, with no Origin header of its own", async () => {
    answer(200, { count: 1 });
    const result = await api("GET", "/api/first-look", { guard: isCount });
    expect(result).toMatchObject({ status: 200, value: { count: 1 } });
    expect(sent[0]!.url).toBe("/api/first-look");
    expect(sent[0]!.init).toMatchObject({ credentials: "same-origin", cache: "no-store" });
    expect(new Headers(sent[0]!.init.headers).has("Origin")).toBe(false);
    expect(sent[0]!.init.body).toBeUndefined();
  });

  it("sends a JSON body exactly as given", async () => {
    answer(202);
    const body = { field: "netAmount", newValue: "184000" };
    const result = await api("PATCH", "/api/lines/lin_x", { body });
    expect(result.status).toBe(202);
    expect(result.value).toBeUndefined();
    expect(sent[0]!.init.method).toBe("PATCH");
    expect(sent[0]!.init.body).toBe(JSON.stringify(body));
    expect(new Headers(sent[0]!.init.headers).get("Content-Type")).toBe("application/json");
  });

  it("sends raw bytes as octet-stream with the caller's headers", async () => {
    answer(204);
    await api("PATCH", "/api/uploads/fil_x", {
      bytes: new Uint8Array([1, 2, 3]),
      headers: { "Upload-Offset": "0" },
    });
    const headers = new Headers(sent[0]!.init.headers);
    expect(headers.get("Content-Type")).toBe("application/octet-stream");
    expect(headers.get("Upload-Offset")).toBe("0");
  });

  it("fails with TIMEOUT when no answer comes within 15 s", async () => {
    jest.useFakeTimers();
    fetchSpy.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal!.addEventListener("abort", () =>
            reject(new DOMException("aborted", "AbortError")),
          );
        }),
    );
    const pending = failure(api("GET", "/api/progress"));
    jest.advanceTimersByTime(REQUEST_TIMEOUT_MS - 1);
    await Promise.resolve();
    jest.advanceTimersByTime(1);
    expect((await pending).code).toBe("TIMEOUT");
  });

  it("sends nothing while offline and fails at once with NETWORK", async () => {
    setOnline(false);
    answer(200, {});
    expect((await failure(api("GET", "/api/progress"))).code).toBe("NETWORK");
    expect(sent).toHaveLength(0);
  });

  it("fails with NETWORK when the connection drops", async () => {
    fetchSpy.mockRejectedValue(new TypeError("Failed to fetch"));
    expect((await failure(api("GET", "/api/progress"))).code).toBe("NETWORK");
  });

  it("fails with GUARD when the answer is not the shape the screen needs", async () => {
    answer(200, { count: "two", hospitalName: CANARY });
    const error = await failure(api("GET", "/api/first-look", { guard: isCount }));
    expect(error.code).toBe("GUARD");
    expect(error.message).toBe("GUARD");
    expect(JSON.stringify(error)).not.toContain(CANARY);
  });

  it.each([
    [403, "GATE_NOT_PASSED"],
    [404, "NOT_FOUND"],
    [409, "JOB_RUNNING"],
    [422, "VALIDATION_FAILED"],
    [429, "RATE_LIMITED"],
    [503, "STORE_UNAVAILABLE"],
  ])(
    "fails a %s answer with its C1 code and status, never the server message",
    async (status, code) => {
      answer(status, { code, message: CANARY });
      const error = await failure(api("GET", "/api/case"));
      expect(error).toMatchObject({ code, status });
      expect(`${error.message} ${error.stack ?? ""}`).not.toContain(CANARY);
    },
  );

  it("fails an error answer with no readable code as INTERNAL", async () => {
    answer(500, "<html>proxy error</html>");
    expect(await failure(api("GET", "/api/case"))).toMatchObject({ code: "INTERNAL", status: 500 });
    answer(502, { code: "not a code" });
    expect((await failure(api("GET", "/api/case"))).code).toBe("INTERNAL");
  });

  it("runs the 401 hook and fails with SESSION_INVALID; the hook can be removed", async () => {
    const hook = jest.fn();
    const remove = setUnauthorisedHook(hook);
    answer(401, { code: "SESSION_INVALID", message: "x" });
    expect((await failure(api("GET", "/api/case"))).code).toBe("SESSION_INVALID");
    expect(hook).toHaveBeenCalledTimes(1);
    remove();
    await failure(api("GET", "/api/case"));
    expect(hook).toHaveBeenCalledTimes(1);
  });

  it("leaves the 401 hook alone on a quiet read (the start screen's probe, Step 21)", async () => {
    const hook = jest.fn();
    const remove = setUnauthorisedHook(hook);
    answer(401, { code: "SESSION_INVALID", message: "x" });
    expect((await failure(api("GET", "/api/progress", { quiet401: true }))).code).toBe(
      "SESSION_INVALID",
    );
    expect(hook).not.toHaveBeenCalled();
    await failure(api("GET", "/api/progress"));
    expect(hook).toHaveBeenCalledTimes(1);
    remove();
  });

  it("leaves a newer hook in place when an older one is removed", async () => {
    const first = jest.fn();
    const second = jest.fn();
    const removeFirst = setUnauthorisedHook(first);
    const removeSecond = setUnauthorisedHook(second);
    removeFirst();
    answer(401, {});
    await failure(api("GET", "/api/case"));
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
    removeSecond();
  });

  it("reads no body on HEAD and returns the answer headers", async () => {
    fetchSpy.mockImplementation(async (url: string, init: RequestInit) => {
      sent.push({ url, init });
      return new Response(null, { status: 200, headers: { "Upload-Offset": "4194304" } });
    });
    const result = await api("HEAD", "/api/uploads/fil_x");
    expect(result.value).toBeUndefined();
    expect(result.headers.get("Upload-Offset")).toBe("4194304");
  });
});

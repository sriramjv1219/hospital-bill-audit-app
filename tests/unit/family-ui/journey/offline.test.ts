/**
 * @jest-environment jsdom
 */
// family-ui code generation Step 46 (NFR3.1, NFR3.2; BR7.8; NFR Req R-12; performance design
// section 8): the offline rules. Detection, held moves, nothing sent while the browser is offline,
// and the next request still tried once the browser has a connection.
import { api } from "@/units/family-ui/api/api";
import { FamilyError } from "@/units/family-ui/api/errors";
import { familyGo } from "@/units/family-ui/journey/familyGo";
import {
  holdMove,
  isOffline,
  noteOnline,
  noteRequest,
  resetOffline,
  setHeldMoveHandler,
  watchOffline,
} from "@/units/family-ui/journey/offline";

let online = true;
beforeAll(() => {
  Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => online });
});
beforeEach(() => {
  online = true;
  resetOffline();
});

function fetchAnswering(result: "ok" | "reject") {
  const spy = jest.fn(async () => {
    if (result === "reject") throw new TypeError("Failed to fetch");
    return { ok: true, status: 200, text: async () => "", headers: {} } as unknown as Response;
  });
  globalThis.fetch = spy as unknown as typeof fetch;
  return spy;
}

describe("detection", () => {
  it("is offline while navigator.onLine is false", () => {
    online = false;
    expect(isOffline()).toBe(true);
    online = true;
    expect(isOffline()).toBe(false);
  });

  it("is offline after a network failure until a request succeeds or `online` fires", () => {
    noteRequest("network");
    expect(isOffline()).toBe(true);
    noteRequest("answered");
    expect(isOffline()).toBe(false);
    noteRequest("network");
    noteOnline();
    expect(isOffline()).toBe(false);
  });

  it("tells its watchers only when the state changes", () => {
    const watch = jest.fn();
    const stop = watchOffline(watch);
    noteRequest("network");
    noteRequest("network");
    noteRequest("answered");
    expect(watch).toHaveBeenCalledTimes(2);
    stop();
    noteRequest("network");
    expect(watch).toHaveBeenCalledTimes(2);
  });
});

describe("api() and the offline state", () => {
  it("sends nothing while the browser is offline and fails with NETWORK", async () => {
    const spy = fetchAnswering("ok");
    online = false;
    await expect(api("GET", "/api/session/status")).rejects.toEqual(new FamilyError("NETWORK"));
    expect(spy).not.toHaveBeenCalled();
  });

  it("records a rejected fetch as offline, and the next answered request clears it", async () => {
    fetchAnswering("reject");
    await expect(api("GET", "/api/session/status")).rejects.toMatchObject({ code: "NETWORK" });
    expect(isOffline()).toBe(true);
    // The status read and keep-alive still try: the browser reports a connection.
    const spy = fetchAnswering("ok");
    await api("POST", "/api/session/keep-alive", { body: { kind: "interaction" } });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(isOffline()).toBe(false);
  });

  it("does not count a timeout as offline", async () => {
    jest.useFakeTimers();
    globalThis.fetch = jest.fn(
      (_input: unknown, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    ) as unknown as typeof fetch;
    const call = api("GET", "/api/session/status");
    const caught = call.catch((e: unknown) => e);
    await jest.advanceTimersByTimeAsync(15_000);
    expect(await caught).toMatchObject({ code: "TIMEOUT" });
    expect(isOffline()).toBe(false);
    jest.useRealTimers();
  });
});

describe("held moves", () => {
  const router = () => ({ push: jest.fn(), replace: jest.fn() });

  it("holds every move while offline and calls the held-move handler", () => {
    const shown = jest.fn();
    setHeldMoveHandler(shown);
    const r = router();
    online = false;
    familyGo(r, "/report");
    familyGo(r, "/upload", { replace: true });
    expect(r.push).not.toHaveBeenCalled();
    expect(r.replace).not.toHaveBeenCalled();
    expect(shown).toHaveBeenCalledTimes(2);
  });

  it("holds after a network failure too, and moves again once a request succeeds", () => {
    const r = router();
    noteRequest("network");
    familyGo(r, "/report/lines");
    expect(r.push).not.toHaveBeenCalled();
    noteRequest("answered");
    familyGo(r, "/report/lines");
    expect(r.push).toHaveBeenCalledWith("/report/lines");
  });

  it("moves at once while online", () => {
    const r = router();
    expect(holdMove()).toBe(false);
    familyGo(r, "/finish");
    expect(r.push).toHaveBeenCalledWith("/finish");
  });

  it("removes only its own handler", () => {
    const first = jest.fn();
    const removeFirst = setHeldMoveHandler(first);
    const second = jest.fn();
    setHeldMoveHandler(second);
    removeFirst();
    online = false;
    holdMove();
    expect(second).toHaveBeenCalledTimes(1);
    expect(first).not.toHaveBeenCalled();
  });
});

/**
 * @jest-environment jsdom
 */
// family-ui code generation Step 43 (W23; US7.4 part; BR3.1 to BR3.7; S20 to S22): the idle watch
// on fake timers against a fake family API. Bodies carry no data.
import "@testing-library/jest-dom";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { setUnauthorisedHook } from "@/units/family-ui/api/api";
import { TEXT, tf } from "@/text/catalogue";
import {
  IDLE_END_S,
  IdleWatch,
  INTERACTION_EVERY_MS,
  minutesLeft,
  NEAR_FROM_S,
  nextReadDelay,
  STATUS_EVERY_MS,
  STATUS_NEAR_MS,
} from "@/units/family-ui/journey/IdleWatch";
import { FakeApi, failWith } from "../screens/screenHarness";

const status = (idleSeconds: number, warn = false, paused = false) => ({
  status: 200,
  body: { idleSeconds, warn, paused },
});

let fake: FakeApi;
let clock = 0;
beforeEach(() => {
  jest.useFakeTimers();
  clock = 1_000_000;
  fake = new FakeApi().on("POST /api/session/keep-alive", { status: 204 }).install();
});
afterEach(() => {
  fake.restore();
  jest.useRealTimers();
});

async function advance(ms: number) {
  clock += ms;
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
}

async function mount(onStatusRead?: () => void) {
  const view = render(<IdleWatch now={() => clock} {...(onStatusRead ? { onStatusRead } : {})} />);
  await act(async () => undefined);
  return view;
}

const reads = () => fake.sent("GET", "/api/session/status").length;

describe("the cadence", () => {
  it("is every 60 s, every 10 s from 1,380 idle seconds, and once at 30:00", () => {
    expect(nextReadDelay(undefined)).toBe(STATUS_EVERY_MS);
    expect(nextReadDelay({ idleSeconds: 100, warn: false, paused: false })).toBe(STATUS_EVERY_MS);
    expect(nextReadDelay({ idleSeconds: NEAR_FROM_S, warn: false, paused: false })).toBe(
      STATUS_NEAR_MS,
    );
    expect(nextReadDelay({ idleSeconds: IDLE_END_S - 4, warn: true, paused: false })).toBe(4_000);
    expect(nextReadDelay({ idleSeconds: 1_700, warn: false, paused: true })).toBe(STATUS_EVERY_MS);
    expect(minutesLeft(1_500)).toBe(5);
    expect(minutesLeft(1_799)).toBe(1);
  });

  it("reads on load, every 60 s, and on return to view", async () => {
    fake.on("GET /api/session/status", status(10));
    const onRead = jest.fn();
    await mount(onRead);
    expect(reads()).toBe(1);
    await advance(STATUS_EVERY_MS);
    expect(reads()).toBe(2);
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(reads()).toBe(3);
    expect(onRead).toHaveBeenCalledTimes(3);
  });

  it("reads every 10 s near the warning while not paused", async () => {
    fake.on("GET /api/session/status", status(NEAR_FROM_S));
    await mount();
    await advance(STATUS_NEAR_MS);
    await advance(STATUS_NEAR_MS);
    expect(reads()).toBe(3);
  });

  it("keeps its cadence when a read fails, and a failure is not a status read", async () => {
    fake.on("GET /api/session/status", failWith(503, "STORE_UNAVAILABLE"));
    const onRead = jest.fn();
    await mount(onRead);
    await advance(STATUS_EVERY_MS);
    expect(reads()).toBe(2);
    expect(onRead).not.toHaveBeenCalled();
  });
});

describe("the warning (S20 to S22)", () => {
  it("opens from the server's answer and names the minutes left", async () => {
    fake.on("GET /api/session/status", status(1_500, true));
    await mount();
    expect(screen.getByTestId("idle-warning")).toBeInTheDocument();
    expect(screen.getByTestId("idle-warning-text")).toHaveTextContent(
      tf("family.session.idle", { minutes: 5 }),
    );
  });

  it("S20: closes within 10 s when another tab's Keep going reset the server's clock", async () => {
    fake.on("GET /api/session/status", [status(1_500, true), status(3)]);
    await mount();
    expect(screen.getByTestId("idle-warning")).toBeInTheDocument();
    await advance(STATUS_NEAR_MS);
    expect(screen.queryByTestId("idle-warning")).toBeNull();
  });

  it("Keep going sends exactly {kind: keep-going} once and closes the warning", async () => {
    fake.on("GET /api/session/status", [status(1_500, true), status(0)]);
    await mount();
    fireEvent.click(screen.getByTestId("idle-keep-going"));
    await act(async () => undefined);
    const sent = fake.sent("POST", "/api/session/keep-alive");
    expect(sent.map((r) => r.body)).toEqual([{ kind: "keep-going" }]);
    expect(screen.queryByTestId("idle-warning")).toBeNull();
  });

  it("Escape is Keep going too", async () => {
    fake.on("GET /api/session/status", [status(1_500, true), status(0)]);
    await mount();
    fireEvent.keyDown(screen.getByTestId("idle-warning"), { key: "Escape" });
    await act(async () => undefined);
    expect(
      fake.sent("POST", "/api/session/keep-alive").filter((r) => {
        return (r.body as { kind: string }).kind === "keep-going";
      }),
    ).toHaveLength(1);
  });

  it("S21: a paused session shows no warning", async () => {
    fake.on("GET /api/session/status", status(1_600, true, true));
    await mount();
    expect(screen.queryByTestId("idle-warning")).toBeNull();
  });

  it("S22: the read at 30:00 that answers 401 goes to the ending hook", async () => {
    fake.on("GET /api/session/status", [
      status(IDLE_END_S - 5, true),
      failWith(401, "SESSION_INVALID"),
    ]);
    const ended = jest.fn();
    const remove = setUnauthorisedHook(ended);
    await mount();
    await advance(5_000);
    expect(ended).toHaveBeenCalledTimes(1);
    remove();
  });
});

describe("keep-alive for real interaction", () => {
  it("sends {kind: interaction} at most once a minute, with no data", async () => {
    fake.on("GET /api/session/status", status(10));
    await mount();
    fireEvent.pointerDown(document.body);
    fireEvent.keyDown(document.body, { key: "a" });
    fireEvent.pointerDown(document.body);
    await act(async () => undefined);
    expect(fake.sent("POST", "/api/session/keep-alive").map((r) => r.body)).toEqual([
      { kind: "interaction" },
    ]);
    clock += INTERACTION_EVERY_MS;
    fireEvent.keyDown(document.body, { key: "b" });
    await act(async () => undefined);
    expect(fake.sent("POST", "/api/session/keep-alive")).toHaveLength(2);
    for (const r of fake.requests) {
      expect(JSON.stringify(r.body ?? {})).not.toMatch(/report|letter|line|search/i);
    }
  });

  it("stops reading once unmounted", async () => {
    fake.on("GET /api/session/status", status(10));
    const view = await mount();
    view.unmount();
    await advance(STATUS_EVERY_MS * 3);
    expect(reads()).toBe(1);
    void TEXT;
  });
});

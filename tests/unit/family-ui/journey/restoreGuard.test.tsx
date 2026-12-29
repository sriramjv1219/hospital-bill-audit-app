/**
 * @jest-environment jsdom
 */
// family-ui code generation Step 43 (NFR8.5; BR1.5; security design section 9; S23): after a
// back-forward restore only "Checking your session…" shows until the status answers.
import "@testing-library/jest-dom";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { TEXT } from "@/text/catalogue";
import { RestoreGuard } from "@/units/family-ui/journey/RestoreGuard";
import { FakeApi, failWith } from "../screens/screenHarness";

let fake: FakeApi;
beforeEach(() => {
  fake = new FakeApi().install();
});
afterEach(() => fake.restore());

function restore(persisted: boolean) {
  const event = new Event("pageshow") as PageTransitionEvent;
  Object.defineProperty(event, "persisted", { value: persisted });
  window.dispatchEvent(event);
}

const STATUS = { status: 200, body: { idleSeconds: 1, warn: false, paused: false } };

describe("RestoreGuard", () => {
  it("does nothing on an ordinary page show", async () => {
    const reload = jest.fn();
    render(<RestoreGuard onEnded={jest.fn()} reload={reload} />);
    await act(async () => restore(false));
    expect(screen.queryByTestId("session-cover")).toBeNull();
    expect(fake.requests).toHaveLength(0);
  });

  it("S23: shows only the cover before the status answers, then reloads on 200", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    fake.on("GET /api/session/status", STATUS);
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo, init?: RequestInit) => {
      await gate;
      return original(input, init);
    }) as typeof fetch;
    const reload = jest.fn();
    const active = jest.fn();
    render(
      <>
        <RestoreGuard onEnded={jest.fn()} reload={reload} onActive={active} />
      </>,
    );
    act(() => restore(true));
    expect(screen.getByTestId("session-cover-text")).toHaveTextContent(
      TEXT["family.session.checking"],
    );
    expect(active).toHaveBeenLastCalledWith(true);
    expect(reload).not.toHaveBeenCalled();
    await act(async () => {
      release();
      await gate;
    });
    await act(async () => undefined);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it("applies BR1.4 on a 401 without the API client's hook", async () => {
    fake.on("GET /api/session/status", failWith(401, "SESSION_INVALID"));
    const ended = jest.fn();
    const reload = jest.fn();
    render(<RestoreGuard onEnded={ended} reload={reload} />);
    await act(async () => restore(true));
    await act(async () => undefined);
    expect(ended).toHaveBeenCalledTimes(1);
    expect(reload).not.toHaveBeenCalled();
  });

  it("keeps the cover with Try again when the status gives no answer", async () => {
    fake.on("GET /api/session/status", [failWith(503, "STORE_UNAVAILABLE"), STATUS]);
    const reload = jest.fn();
    render(<RestoreGuard onEnded={jest.fn()} reload={reload} />);
    await act(async () => restore(true));
    await act(async () => undefined);
    expect(screen.getByTestId("session-cover-text")).toHaveTextContent(
      TEXT["family.session.check-unanswered"],
    );
    fireEvent.click(screen.getByTestId("session-cover-try-again"));
    await act(async () => undefined);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});

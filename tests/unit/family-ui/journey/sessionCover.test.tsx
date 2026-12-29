/**
 * @jest-environment jsdom
 */
// family-ui code generation Steps 44 to 46 (NFR8.5, NFR8.6, NFR3.2; BR1.5; security design
// sections 9 and 10; NFR Design R-08; Infrastructure Design R-07): the provider's session cover,
// its return check, the load-time file-ID rebuild and the offline message, against a fake family
// API. Synthetic data only.
import "@testing-library/jest-dom";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { TEXT } from "@/text/catalogue";
import type { JourneyContextValue } from "@/units/family-ui/journey/JourneyProvider";
import { familyGo } from "@/units/family-ui/journey/familyGo";
import { FamilyFrame } from "@/units/family-ui/shell/FamilyFrame";
import { fullReport } from "../../../fixtures/synthetic/family-ui/reports";
import { FakeApi, failWith, renderScreen } from "../screens/screenHarness";

let mockPath = "/report";
const mockRouter = { push: jest.fn(), replace: jest.fn() };
jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  usePathname: () => mockPath,
}));

let visibility: DocumentVisibilityState = "visible";
let online = true;
beforeAll(() => {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => visibility,
  });
  Object.defineProperty(window.navigator, "onLine", { configurable: true, get: () => online });
});

const STATUS = { status: 200, body: { idleSeconds: 10, warn: false, paused: false } };
const listing = (...ids: string[]) => ({
  status: 200,
  body: {
    files: ids.map((fileId) => ({
      fileId,
      uploadState: "complete",
      sizeBytes: 10,
      documentType: "final-bill",
    })),
  },
});

let fake: FakeApi;
beforeEach(() => {
  visibility = "visible";
  online = true;
  mockPath = "/report";
  mockRouter.push.mockReset();
  fake = new FakeApi().on("GET /api/session/status", STATUS).install();
});
afterEach(() => fake.restore());

async function setVisibility(next: DocumentVisibilityState) {
  visibility = next;
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

function mount(options: { replace?: jest.Mock; withData?: boolean } = {}) {
  let journey!: JourneyContextValue;
  const replace = options.replace ?? jest.fn();
  renderScreen(<p data-testid="screen-text">synthetic screen</p>, {
    guards: true,
    replace,
    onJourney: (j) => (journey = j),
    actions:
      options.withData === false
        ? []
        : [
            { type: "file-id-added", fileId: "f-1" },
            { type: "report", report: fullReport() },
          ],
  });
  return { journey: () => journey, replace };
}

const cover = () => screen.queryByTestId("session-cover");
const screenWrap = () => screen.getByTestId("family-screen");

describe("the cover (R-08)", () => {
  it("is raised on hide when the store holds check data, with the screen inert", async () => {
    fake.on("GET /api/uploads", listing("f-1"));
    mount();
    await screen.findByTestId("screen-text");
    expect(cover()).toBeNull();
    await setVisibility("hidden");
    expect(cover()).toBeInTheDocument();
    expect(screenWrap()).toHaveAttribute("inert");
    expect(screenWrap()).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByTestId("session-cover-text")).toHaveTextContent(
      TEXT["family.session.checking"],
    );
  });

  it("is not raised without check data", async () => {
    mount({ withData: false });
    await screen.findByTestId("screen-text");
    await setVisibility("hidden");
    expect(cover()).toBeNull();
    await setVisibility("visible");
    expect(cover()).toBeNull();
  });

  it("is raised on return before the check, and lifts on 'same'", async () => {
    fake.on("GET /api/uploads", listing("f-1"));
    const { journey } = mount();
    await waitFor(() => expect(journey().state.idState).toBe("read"));
    await setVisibility("hidden");
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo, init?: RequestInit) => {
      await gate;
      return original(input, init);
    }) as typeof fetch;
    await setVisibility("visible");
    expect(cover()).toBeInTheDocument();
    release();
    await waitFor(() => expect(cover()).toBeNull());
    expect(screenWrap()).not.toHaveAttribute("inert");
  });

  it("covers data that arrives while the tab is hidden in the same render", async () => {
    const { journey } = mount({ withData: false });
    await screen.findByTestId("screen-text");
    await setVisibility("hidden");
    expect(cover()).toBeNull();
    act(() => journey().dispatch({ type: "report", report: fullReport() }));
    expect(cover()).toBeInTheDocument();
    expect(screenWrap()).toHaveAttribute("inert");
  });

  it("ends the tab to / without posting when the session lists another check", async () => {
    fake.on("GET /api/uploads", [listing("f-1"), listing("f-other")]);
    const { replace, journey } = mount();
    await waitFor(() => expect(journey().state.idState).toBe("read"));
    await setVisibility("hidden");
    await setVisibility("visible");
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
  });

  it("ends with the ended view on a 401", async () => {
    fake.on("GET /api/session/status", [STATUS, failWith(401, "SESSION_INVALID")]);
    const { replace } = mount();
    await screen.findByTestId("screen-text");
    await setVisibility("hidden");
    await setVisibility("visible");
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/?end=ended"));
  });

  it("lifts as offline with the message, and is raised again on no answer after `online`", async () => {
    fake.on("GET /api/uploads", listing("f-1"));
    renderScreen(
      <FamilyFrame>
        <p data-testid="screen-text">synthetic screen</p>
      </FamilyFrame>,
      {
        guards: true,
        actions: [
          { type: "file-id-added", fileId: "f-1" },
          { type: "report", report: fullReport() },
        ],
      },
    );
    await screen.findByTestId("screen-text");
    await setVisibility("hidden");
    online = false;
    await setVisibility("visible");
    await waitFor(() => expect(cover()).toBeNull());
    expect(screen.getByTestId("family-offline")).toHaveTextContent(
      TEXT["family.offline.report-kept"],
    );
    // What was shown stays.
    expect(screen.getByTestId("screen-text")).toBeInTheDocument();
    fake.on("GET /api/session/status", failWith(503, "STORE_UNAVAILABLE"));
    online = true;
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    await waitFor(() =>
      expect(screen.getByTestId("session-cover")).toHaveAttribute("data-state", "unanswered"),
    );
    expect(screen.getByTestId("session-cover-try-again")).toBeInTheDocument();
    fake.on("GET /api/session/status", STATUS);
    fireEvent.click(screen.getByTestId("session-cover-try-again"));
    await waitFor(() => expect(cover()).toBeNull());
  });
});

describe("the load-time file-ID rebuild (R-07 steps 1 and 2)", () => {
  it("reads GET /uploads on a bill-data address and records the IDs while visible", async () => {
    fake.on("GET /api/uploads", listing("f-1", "f-2"));
    const { journey } = mount({ withData: false });
    await waitFor(() => expect(journey().state.checkFileIds).toEqual(["f-1", "f-2"]));
    expect(journey().state.idState).toBe("read");
    expect(fake.sent("GET", "/api/uploads")).toHaveLength(1);
  });

  it("sends no read of its own on /upload (the screen's list read is recorded instead)", async () => {
    mockPath = "/upload";
    const { journey } = mount({ withData: false });
    await screen.findByTestId("screen-text");
    expect(fake.sent("GET", "/api/uploads")).toHaveLength(0);
    expect(journey().state.idState).toBe("not-read");
  });

  it("does not record a listing that answers after the tab was hidden", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const original = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo, init?: RequestInit) => {
      if (String(input) === "/api/uploads") await gate;
      return original(input, init);
    }) as typeof fetch;
    fake.on("GET /api/uploads", listing("f-1"));
    const { journey } = mount({ withData: false });
    await screen.findByTestId("screen-text");
    await setVisibility("hidden");
    release();
    await waitFor(() => expect(journey().state.visibleSinceLoad).toBe(false));
    await act(async () => undefined);
    expect(journey().state.checkFileIds).toEqual([]);
    expect(journey().state.idState).toBe("not-read");
  });

  it("does not rebuild on / and /consent", async () => {
    mockPath = "/consent";
    mount({ withData: false });
    await screen.findByTestId("screen-text");
    expect(fake.sent("GET", "/api/uploads")).toHaveLength(0);
  });
});

describe("held moves show the offline message (Step 46)", () => {
  function Mover() {
    return (
      <button data-testid="move" onClick={() => familyGo(mockRouter, "/report/lines")}>
        move
      </button>
    );
  }

  it.each([
    [true, "family.offline.report-kept"],
    [false, "family.offline.work-kept"],
  ] as const)("with a report held: %s", async (withReport, key) => {
    renderScreen(
      <FamilyFrame>
        <Mover />
      </FamilyFrame>,
      { actions: withReport ? [{ type: "report", report: fullReport() }] : [] },
    );
    online = false;
    fireEvent.click(await screen.findByTestId("move"));
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(await screen.findByTestId("family-offline")).toHaveTextContent(TEXT[key]);
    online = true;
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    await waitFor(() => expect(screen.queryByTestId("family-offline")).toBeNull());
    fireEvent.click(screen.getByTestId("move"));
    expect(mockRouter.push).toHaveBeenCalledWith("/report/lines");
  });
});

describe("the provider and the tab channel (Step 44)", () => {
  class FakeBroadcast {
    static all: FakeBroadcast[] = [];
    static posted: unknown[] = [];
    onmessage: ((event: MessageEvent) => void) | null = null;
    constructor(readonly name: string) {
      FakeBroadcast.all.push(this);
    }
    postMessage(message: unknown) {
      FakeBroadcast.posted.push(message);
    }
    close() {}
    /** Another tab posts. */
    static deliver(message: unknown) {
      for (const c of FakeBroadcast.all) c.onmessage?.({ data: message } as MessageEvent);
    }
  }
  const previous = (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;
  beforeEach(() => {
    FakeBroadcast.all = [];
    FakeBroadcast.posted = [];
    (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = FakeBroadcast;
  });
  afterEach(() => {
    (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = previous;
  });

  it("an ending by the family's own action posts 'ended' once, then ends", async () => {
    const { journey, replace } = mount();
    await screen.findByTestId("screen-text");
    act(() => journey().endByFamily("done"));
    expect(FakeBroadcast.posted).toEqual(["ended"]);
    expect(replace).toHaveBeenCalledWith("/?end=done");
  });

  it("the first ending is final: a late 401 or message after it neither loads again nor posts", async () => {
    // CI failure of 2026-12-29 (skeleton journey "a bill that cannot be read"): after "Finish" the
    // wiped Finish screen read the report again, the finished session answered 401, and that
    // second ending replaced the Done view with a plain `/` before the first load committed.
    fake.on("GET /api/report", failWith(401, "SESSION_INVALID"));
    const { journey, replace } = mount();
    await screen.findByTestId("screen-text");
    act(() => journey().endByFamily("done"));
    const { api } = await import("@/units/family-ui/api/api");
    await act(async () => {
      await api("GET", "/api/report").catch(() => undefined);
    });
    act(() => FakeBroadcast.deliver("ended"));
    expect(replace.mock.calls).toEqual([["/?end=done"]]);
    expect(FakeBroadcast.posted).toEqual(["ended"]);
  });

  it("a tab holding check data ends on 'ended' and posts nothing", async () => {
    const { replace } = mount();
    await screen.findByTestId("screen-text");
    act(() => FakeBroadcast.deliver("ended"));
    expect(replace).toHaveBeenCalledWith("/?end=ended");
    expect(FakeBroadcast.posted).toEqual([]);
  });

  it("a tab with no check data ignores both messages; other values are ignored", async () => {
    const replace = jest.fn();
    mount({ withData: false, replace });
    await screen.findByTestId("screen-text");
    act(() => FakeBroadcast.deliver("ended"));
    await act(async () => FakeBroadcast.deliver("check-session"));
    expect(replace).not.toHaveBeenCalled();
    expect(fake.sent("GET", "/api/session/status").length).toBeLessThanOrEqual(1);
  });

  it("other values are ignored by a tab holding check data", async () => {
    const { replace } = mount();
    await screen.findByTestId("screen-text");
    act(() => FakeBroadcast.deliver({ ended: true }));
    act(() => FakeBroadcast.deliver("END"));
    expect(replace).not.toHaveBeenCalled();
  });

  it("on 'check-session' it reads the status and ends only on a 401", async () => {
    const { replace } = mount();
    await screen.findByTestId("screen-text");
    await act(async () => FakeBroadcast.deliver("check-session"));
    await act(async () => undefined);
    expect(replace).not.toHaveBeenCalled();
    fake.on("GET /api/session/status", failWith(401, "SESSION_INVALID"));
    await act(async () => FakeBroadcast.deliver("check-session"));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/?end=ended"));
    // Ending because of a message never posts.
    expect(FakeBroadcast.posted).toEqual([]);
  });

  it("a 401 posts 'check-session' only from a tab holding check data", async () => {
    fake.on("GET /api/report", failWith(401, "SESSION_INVALID"));
    const { journey } = mount();
    await screen.findByTestId("screen-text");
    expect(journey().state.report).toBeDefined();
    const { api } = await import("@/units/family-ui/api/api");
    await act(async () => {
      await api("GET", "/api/report").catch(() => undefined);
    });
    expect(FakeBroadcast.posted).toEqual(["check-session"]);
  });

  it("a 401 in a tab with no check data posts nothing", async () => {
    fake.on("GET /api/report", failWith(401, "SESSION_INVALID"));
    mount({ withData: false });
    await screen.findByTestId("screen-text");
    const { api } = await import("@/units/family-ui/api/api");
    await act(async () => {
      await api("GET", "/api/report").catch(() => undefined);
    });
    expect(FakeBroadcast.posted).toEqual([]);
  });

  it("the missed-message ending to / posts nothing", async () => {
    fake.on("GET /api/uploads", [listing("f-1"), listing("f-other")]);
    const { replace, journey } = mount();
    await waitFor(() => expect(journey().state.idState).toBe("read"));
    await setVisibility("hidden");
    await setVisibility("visible");
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
    expect(FakeBroadcast.posted).toEqual([]);
  });
});

describe("R-12 on /upload (Step 45)", () => {
  it("a tab returning 'not-read' on /upload keeps only local files and records the fresh list", async () => {
    mockPath = "/upload";
    fake.on("GET /api/uploads", [failWith(503, "STORE_UNAVAILABLE"), listing("f-new")]);
    let journey!: JourneyContextValue;
    renderScreen(<p data-testid="screen-text">synthetic screen</p>, {
      guards: true,
      onJourney: (j) => (journey = j),
      actions: [{ type: "file-id-added", fileId: "f-1" }],
    });
    await screen.findByTestId("screen-text");
    // The screen's first list read fails: the rebuild stays "not-read".
    await act(async () => {
      await journey.engine.refresh();
    });
    expect(journey.state.idState).toBe("not-read");
    await setVisibility("hidden");
    await setVisibility("visible");
    await waitFor(() => expect(cover()).toBeNull());
    expect(journey.state.otherCheckFile).toBe(false);
    expect(journey.state.checkFileIds).toEqual(["f-new"]);
    expect(journey.state.idState).toBe("read");
    expect(journey.state.uploads.files.map((f) => f.fileId)).toEqual(["f-new"]);
  });
});

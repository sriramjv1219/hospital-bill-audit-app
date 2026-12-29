/**
 * @jest-environment jsdom
 */
// family-ui code generation Step 21 (W1; US1.2; BR1.4, BR1.7, BR1.8, BR1.10; S35, S36): M1 and the
// ending views against a fake family API. Synthetic values only.
import "@testing-library/jest-dom";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { TEXT } from "@/text/catalogue";
import type { JourneyContextValue } from "@/units/family-ui/journey/JourneyProvider";
import { StartScreen } from "@/units/family-ui/screens/start/StartScreen";
import {
  endViewOf,
  probeSession,
  routeOfProgress,
} from "@/units/family-ui/screens/start/startProbe";
import { FakeApi, failWith, renderScreen } from "./screenHarness";

const mockRouter = { push: jest.fn(), replace: jest.fn() };
jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  usePathname: () => "/",
}));

const STATUS = { status: 200, body: { idleSeconds: 0, warn: false, paused: false } };
const RUNNING = {
  jobState: "running",
  steps: [],
  reportReady: false,
  tooLong: false,
  firstLookReady: false,
  failedPages: 0,
};

let fake: FakeApi;
beforeEach(() => {
  mockRouter.push.mockReset();
  mockRouter.replace.mockReset();
  fake = new FakeApi().install();
});
afterEach(() => fake.restore());

describe("endViewOf and routeOfProgress", () => {
  it("reads only the known ending flags", () => {
    expect(endViewOf("ended")).toBe("ended");
    expect(endViewOf(["done", "x"])).toBe("done");
    expect(endViewOf("other")).toBeUndefined();
    expect(endViewOf(undefined)).toBeUndefined();
  });

  it("continues a check where it stands", () => {
    expect(routeOfProgress({ ...RUNNING, reportReady: true } as never)).toBe("/report");
    expect(routeOfProgress({ ...RUNNING, jobState: "completed" } as never)).toBe("/confirm");
    expect(routeOfProgress(RUNNING as never)).toBe("/progress");
  });
});

describe("probeSession (BR1.8)", () => {
  it("is fresh on a 401 and an error on any other failure of the status read", async () => {
    fake.on("GET /api/session/status", failWith(401, "SESSION_INVALID"));
    expect(await probeSession()).toEqual({ kind: "fresh" });
    fake.on("GET /api/session/status", failWith(500, "INTERNAL"));
    expect(await probeSession()).toEqual({ kind: "error" });
  });

  it("is live with a job, live at /upload with a listed file, else empty", async () => {
    fake
      .on("GET /api/session/status", STATUS)
      .on("GET /api/progress", { status: 200, body: RUNNING });
    expect(await probeSession()).toEqual({ kind: "live", route: "/progress" });
    fake.on("GET /api/progress", failWith(404, "NOT_FOUND"));
    fake.on("GET /api/uploads", {
      status: 200,
      body: {
        files: [{ fileId: "f", uploadState: "complete", sizeBytes: 1, documentType: "final-bill" }],
      },
    });
    expect(await probeSession()).toEqual({ kind: "live", route: "/upload" });
    fake.on("GET /api/uploads", { status: 200, body: { files: [] } });
    expect(await probeSession()).toEqual({ kind: "empty" });
  });

  it("is empty before the gates and fresh or an error for the other answers", async () => {
    fake
      .on("GET /api/session/status", STATUS)
      .on("GET /api/progress", failWith(403, "GATE_NOT_PASSED"));
    expect(await probeSession()).toEqual({ kind: "empty" });
    fake.on("GET /api/progress", failWith(401, "SESSION_INVALID"));
    expect(await probeSession()).toEqual({ kind: "fresh" });
    fake.on("GET /api/progress", failWith(500, "INTERNAL"));
    expect(await probeSession()).toEqual({ kind: "error" });
    fake
      .on("GET /api/progress", failWith(404, "NOT_FOUND"))
      .on("GET /api/uploads", failWith(403, "GATE_NOT_PASSED"));
    expect(await probeSession()).toEqual({ kind: "empty" });
    fake.on("GET /api/uploads", failWith(401, "SESSION_INVALID"));
    expect(await probeSession()).toEqual({ kind: "fresh" });
    fake.on("GET /api/uploads", failWith(500, "INTERNAL"));
    expect(await probeSession()).toEqual({ kind: "error" });
  });
});

describe("M1 start", () => {
  it("shows the start content and starts a session only on 'Start my check' (happy path)", async () => {
    fake
      .on("GET /api/session/status", failWith(401, "SESSION_INVALID"))
      .on("POST /api/session", { status: 201 });
    let journey: JourneyContextValue | undefined;
    renderScreen(<StartScreen />, { onJourney: (j) => (journey = j) });
    expect(screen.getByTestId("start-heading")).toHaveTextContent(TEXT["family.start.heading"]);
    expect(screen.getByTestId("start-not")).toHaveTextContent(TEXT["family.start.not.advice"]);
    const start = screen.getByTestId("start-start");
    await waitFor(() => expect(start).toBeEnabled());
    expect(fake.sent("POST", "/api/session")).toHaveLength(0);
    expect(journey!.state.noticeSeen).toBe(true);
    fireEvent.click(start);
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith("/consent"));
    expect(fake.sent("POST", "/api/session")[0]!.body).toEqual({});
  });

  it("offers 'Continue your check' where a check has real progress (S36)", async () => {
    fake.on("GET /api/session/status", STATUS).on("GET /api/progress", {
      status: 200,
      body: { ...RUNNING, jobState: "completed", reportReady: true },
    });
    renderScreen(<StartScreen />);
    fireEvent.click(await screen.findByTestId("start-continue"));
    expect(mockRouter.push).toHaveBeenCalledWith("/report");
    expect(screen.queryByTestId("start-start")).not.toBeInTheDocument();
  });

  it("shows an error with 'Try again' when the probe fails, and reads again", async () => {
    fake.on("GET /api/session/status", [
      failWith(500, "INTERNAL"),
      failWith(401, "SESSION_INVALID"),
    ]);
    renderScreen(<StartScreen />);
    expect(await screen.findByTestId("start-error")).toBeInTheDocument();
    expect(screen.getByTestId("start-start")).toBeDisabled();
    fireEvent.click(screen.getByTestId("start-try-again"));
    await waitFor(() => expect(screen.getByTestId("start-start")).toBeEnabled());
    expect(screen.queryByTestId("start-error")).not.toBeInTheDocument();
  });

  it("shows the error when starting the session fails and stays on M1", async () => {
    fake
      .on("GET /api/session/status", failWith(401, "SESSION_INVALID"))
      .on("POST /api/session", failWith(503, "INTERNAL"));
    renderScreen(<StartScreen />);
    await waitFor(() => expect(screen.getByTestId("start-start")).toBeEnabled());
    fireEvent.click(screen.getByTestId("start-start"));
    expect(await screen.findByTestId("start-error")).toBeInTheDocument();
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it("'Leave' ends an empty session and says nothing was uploaded", async () => {
    fake
      .on("GET /api/session/status", STATUS)
      .on("GET /api/progress", failWith(403, "GATE_NOT_PASSED"))
      .on("DELETE /api/session", { status: 200, body: { deleted: true } });
    renderScreen(<StartScreen />);
    await waitFor(() => expect(screen.getByTestId("start-leave")).toBeEnabled());
    fireEvent.click(screen.getByTestId("start-leave"));
    expect(await screen.findByTestId("start-left")).toHaveTextContent(TEXT["family.start.left"]);
    expect(fake.sent("DELETE", "/api/session")).toHaveLength(1);
  });

  it("'Leave' with no session sends nothing, and a failed delete shows the error", async () => {
    fake.on("GET /api/session/status", failWith(401, "SESSION_INVALID"));
    const first = renderScreen(<StartScreen />);
    await waitFor(() => expect(screen.getByTestId("start-leave")).toBeEnabled());
    fireEvent.click(screen.getByTestId("start-leave"));
    expect(await screen.findByTestId("start-left")).toBeInTheDocument();
    expect(fake.sent("DELETE", "/api/session")).toHaveLength(0);
    first.unmount();

    fake
      .on("GET /api/session/status", STATUS)
      .on("GET /api/progress", failWith(403, "GATE_NOT_PASSED"))
      .on("DELETE /api/session", failWith(500, "INTERNAL"));
    renderScreen(<StartScreen />);
    await waitFor(() => expect(screen.getByTestId("start-leave")).toBeEnabled());
    fireEvent.click(screen.getByTestId("start-leave"));
    expect(await screen.findByTestId("start-error")).toBeInTheDocument();
    expect(screen.queryByTestId("start-left")).not.toBeInTheDocument();
  });
});

describe("the ending views (BR1.10)", () => {
  it.each(["ended", "discarded", "discarded-deleting", "done", "done-deleting"] as const)(
    "draws the %s view, sends nothing and drops the flag from the address",
    (view) => {
      const replaceState = jest.spyOn(window.history, "replaceState");
      renderScreen(<StartScreen end={view} />);
      expect(screen.getByTestId(`start-${view}`)).toBeInTheDocument();
      expect(fake.requests).toHaveLength(0);
      expect(replaceState).toHaveBeenCalledWith(null, "", "/");
      const offers = view === "ended" || view.startsWith("done");
      expect(screen.queryByTestId("start-new-check") !== null).toBe(offers);
      replaceState.mockRestore();
    },
  );

  it("'Start a new check' loads / when this browser holds no other check (S25)", async () => {
    fake.on("GET /api/session/status", failWith(401, "SESSION_INVALID"));
    const replace = jest.fn();
    renderScreen(<StartScreen end="done" />, { replace });
    fireEvent.click(screen.getByTestId("start-new-check"));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
  });

  it("asks before replacing a live check, and replaces it on yes (S35)", async () => {
    fake
      .on("GET /api/session/status", STATUS)
      .on("GET /api/progress", { status: 200, body: RUNNING })
      .on("POST /api/session", { status: 200, body: { previousDeleted: true } });
    const replace = jest.fn();
    renderScreen(<StartScreen end="ended" />, { replace });
    fireEvent.click(screen.getByTestId("start-new-check"));
    expect(await screen.findByTestId("start-replace-dialog")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("start-replace-dialog-confirm"));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/"));
    expect(fake.sent("POST", "/api/session")[0]!.body).toEqual({ replaceExisting: true });
  });

  it("keeps the view with an error when the probe or the replace fails", async () => {
    fake.on("GET /api/session/status", failWith(500, "INTERNAL"));
    const replace = jest.fn();
    const first = renderScreen(<StartScreen end="done" />, { replace });
    fireEvent.click(screen.getByTestId("start-new-check"));
    expect(await screen.findByTestId("start-error")).toBeInTheDocument();
    first.unmount();

    fake
      .on("GET /api/session/status", STATUS)
      .on("GET /api/progress", { status: 200, body: RUNNING })
      .on("POST /api/session", failWith(500, "INTERNAL"));
    renderScreen(<StartScreen end="done" />, { replace });
    fireEvent.click(screen.getByTestId("start-new-check"));
    fireEvent.click(await screen.findByTestId("start-replace-dialog-confirm"));
    expect(await screen.findByTestId("start-error")).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
  });

  it("cancelling the replace question keeps the view", async () => {
    fake
      .on("GET /api/session/status", STATUS)
      .on("GET /api/progress", { status: 200, body: RUNNING });
    renderScreen(<StartScreen end="done" />);
    fireEvent.click(screen.getByTestId("start-new-check"));
    fireEvent.click(await screen.findByTestId("start-replace-dialog-cancel"));
    await waitFor(() =>
      expect(screen.queryByTestId("start-replace-dialog")).not.toBeInTheDocument(),
    );
    expect(fake.sent("POST", "/api/session")).toHaveLength(0);
  });
});

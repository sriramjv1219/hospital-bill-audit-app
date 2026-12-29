/**
 * @jest-environment jsdom
 */
// family-ui code generation Steps 15 and 16 (NFR8.1, NFR8.3; BR2.5, BR2.8, BR2.9, BR12.3): the
// store's actions, the pagehide wipe, endTab and the provider. Synthetic data only.
import { act, render } from "@testing-library/react";
import { createElement, useEffect } from "react";
import type { ReportContent } from "@/contracts/types/shapes";
import { api } from "@/units/family-ui/api/api";
import {
  endTab,
  endTarget,
  registerStopper,
  setLeavePromptRemover,
  trackObjectUrl,
  revokeObjectUrl,
} from "@/units/family-ui/journey/endTab";
import {
  JourneyProvider,
  registerScreenReads,
  useJourney,
  useJourneyEvent,
  type JourneyContextValue,
  type JourneyProviderProps,
} from "@/units/family-ui/journey/JourneyProvider";
import {
  discardState,
  hasCheckData,
  hasFullReport,
  reportUnsaved,
} from "@/units/family-ui/journey/selectors";
import { INITIAL_STATE, journeyReducer, type JourneyState } from "@/units/family-ui/journey/store";

jest.mock("next/navigation", () => ({ usePathname: () => "/report" }));

const report = (revision: number, purpose: "full" | "first-look" = "full") =>
  ({ revision, purpose, reportId: `rep_${revision}` }) as unknown as ReportContent;

const PROGRESS = {
  jobState: "running",
  steps: [],
  reportReady: false,
  tooLong: false,
  firstLookReady: false,
  failedPages: 0,
} as const;

/** A tab holding every kind of check data, plus the flags. */
function fullTab(): JourneyState {
  let s = INITIAL_STATE;
  const steps: Parameters<typeof journeyReducer>[1][] = [
    { type: "notice-seen" },
    { type: "camera-tips-hidden" },
    { type: "session-known", value: "live" },
    { type: "consent-answered" },
    { type: "declaration-answered" },
    { type: "beta-agreed", agreed: true },
    {
      type: "uploads",
      uploads: {
        files: [
          {
            localKey: "k1",
            fileId: "fil_1",
            name: "bill.pdf",
            sizeBytes: 9,
            status: { kind: "done", pages: 1, type: "final-bill" },
          },
        ],
        knowsAllFiles: true,
      },
    },
    { type: "estimate-start", at: 1000 },
    { type: "job", job: PROGRESS as never },
    { type: "case-view", caseView: { billStageMismatch: false } as never },
    { type: "lines-view", linesView: { lines: [], unreadLines: [], toConfirm: [] } as never },
    { type: "lines-return-to", to: "/report" },
    { type: "replaced-value", lineId: "lin_1", field: "netAmount", value: "750000" },
    { type: "report", report: report(1) },
    { type: "report", report: report(2), notice: "Your report was updated." },
    { type: "case-submitted" },
    { type: "dispute-pack", report: report(2) },
    { type: "waiting", value: "updating" },
    {
      type: "letter",
      letterType: "billing-query-list",
      memo: { letter: { letterType: "billing-query-list" } as never, edited: "Synthetic edit" },
    },
    { type: "rating", findingId: "fnd_1", memo: { rating: "wrong", reason: "amount-wrong" } },
    { type: "panel", findingId: "fnd_1" },
    { type: "saved", revision: 2 },
    { type: "check-file-ids", ids: ["fil_1", "fil_1", "fil_2"] },
    { type: "visible", value: true },
  ];
  for (const a of steps) s = journeyReducer(s, a);
  return s;
}

describe("the store's actions", () => {
  it("sets the flags and data of every action", () => {
    const s = fullTab();
    expect(s).toMatchObject({
      noticeSeen: true,
      cameraTipsHidden: true,
      sessionKnown: "live",
      consentAnswered: true,
      declarationAnswered: true,
      betaAgreed: true,
      estimateStart: 1000,
      linesReturnTo: "/report",
      replacedValues: { lin_1: { netAmount: "750000" } },
      caseSubmitted: true,
      waiting: "updating",
      panel: "fnd_1",
      notice: "Your report was updated.",
      save: { savedRevision: 2 },
      checkFileIds: ["fil_1", "fil_2"],
      idState: "read",
      visibleSinceLoad: true,
    });
    expect(s.report?.revision).toBe(2);
    expect(s.previous?.revision).toBe(1);
  });

  it("keeps the shown report when an older or equal revision arrives", () => {
    const s = fullTab();
    expect(journeyReducer(s, { type: "report", report: report(1) })).toBe(s);
    expect(journeyReducer(s, { type: "report", report: report(2) })).toBe(s);
  });

  it("never keeps a first-look answer as the report, and asks for details instead (BR6.10)", () => {
    const s = journeyReducer(INITIAL_STATE, { type: "report", report: report(5, "first-look") });
    expect(s.report).toBeUndefined();
    expect(s.detailsNeeded).toBe(true);
    const full = journeyReducer(s, { type: "report", report: report(6) });
    expect(full.detailsNeeded).toBe(false);
  });

  it("clears optional fields and map entries", () => {
    let s = fullTab();
    s = journeyReducer(s, { type: "estimate-start" });
    s = journeyReducer(s, { type: "dispute-pack" });
    s = journeyReducer(s, { type: "panel" });
    s = journeyReducer(s, { type: "notice" });
    s = journeyReducer(s, { type: "letter", letterType: "billing-query-list" });
    s = journeyReducer(s, { type: "rating", findingId: "fnd_1" });
    s = journeyReducer(s, { type: "replaced-value", lineId: "lin_1", field: "netAmount" });
    s = journeyReducer(s, { type: "file-id-removed", fileId: "fil_1" });
    expect(s.estimateStart).toBeUndefined();
    expect(s.disputePack).toBeUndefined();
    expect(s.panel).toBeUndefined();
    expect(s.notice).toBeUndefined();
    expect(s.letters).toEqual({});
    expect(s.ratings).toEqual({});
    expect(s.replacedValues).toEqual({});
    expect(s.checkFileIds).toEqual(["fil_2"]);
  });

  it("adds a file ID without touching the id state, and once only (Step 24)", () => {
    let s = journeyReducer(INITIAL_STATE, { type: "id-state", value: "not-read" });
    s = journeyReducer(s, { type: "file-id-added", fileId: "fil_9" });
    expect(s.checkFileIds).toEqual(["fil_9"]);
    expect(s.idState).toBe("not-read");
    s = journeyReducer(s, { type: "file-id-added", fileId: "fil_9" });
    expect(s.checkFileIds).toEqual(["fil_9"]);
  });

  it("clears details-needed when the case is submitted (Step 29)", () => {
    let s = journeyReducer(INITIAL_STATE, { type: "details-needed", value: true });
    s = journeyReducer(s, { type: "case-submitted" });
    expect(s.caseSubmitted).toBe(true);
    expect(s.detailsNeeded).toBe(false);
  });

  it("records the id state and details-needed directly", () => {
    let s = journeyReducer(INITIAL_STATE, { type: "id-state", value: "not-read" });
    s = journeyReducer(s, { type: "details-needed", value: true });
    expect(s).toMatchObject({ idState: "not-read", detailsNeeded: true });
  });

  it("wipes bill data on pagehide and keeps the flags, the answers and the save record", () => {
    const s = journeyReducer(fullTab(), { type: "pagehide" });
    expect(hasCheckData(s)).toBe(false);
    expect(s).toMatchObject({
      noticeSeen: true,
      cameraTipsHidden: true,
      sessionKnown: "live",
      consentAnswered: true,
      declarationAnswered: true,
      save: { savedRevision: 2 },
      caseSubmitted: false,
      waiting: "none",
      replacedValues: {},
      letters: {},
      ratings: {},
      checkFileIds: [],
      visibleSinceLoad: false,
    });
    expect(s.report).toBeUndefined();
    expect(s.idState).toBeUndefined();
  });

  it("wipes every field at an ending but the two flags that hold no bill data", () => {
    const s = journeyReducer(fullTab(), { type: "end" });
    expect(s).toEqual({ ...INITIAL_STATE, noticeSeen: true, cameraTipsHidden: true });
  });
});

describe("the report-page additions of Group 3", () => {
  it("report-refresh replaces only a full report of the same revision", () => {
    const shown = { ...INITIAL_STATE, report: report(2) };
    const same = report(2);
    expect(journeyReducer(shown, { type: "report-refresh", report: same }).report).toBe(same);
    expect(journeyReducer(shown, { type: "report-refresh", report: report(3) })).toBe(shown);
    expect(journeyReducer(shown, { type: "report-refresh", report: report(2, "first-look") })).toBe(
      shown,
    );
    expect(journeyReducer(INITIAL_STATE, { type: "report-refresh", report: same })).toBe(
      INITIAL_STATE,
    );
  });

  it("lines-return-to sets the lines filter, 'all' unless named", () => {
    const waiting = journeyReducer(INITIAL_STATE, {
      type: "lines-return-to",
      to: "/report",
      filter: "needs-look",
    });
    expect(waiting).toMatchObject({ linesReturnTo: "/report", linesFilter: "needs-look" });
    expect(journeyReducer(waiting, { type: "lines-return-to", to: "/confirm" }).linesFilter).toBe(
      "all",
    );
  });
});

describe("the selectors", () => {
  it("finds check data in any bill field, and none in flags alone", () => {
    expect(hasCheckData(INITIAL_STATE)).toBe(false);
    let flags = journeyReducer(INITIAL_STATE, { type: "notice-seen" });
    flags = journeyReducer(flags, { type: "consent-answered" });
    expect(hasCheckData(flags)).toBe(false);
    expect(hasCheckData(journeyReducer(flags, { type: "check-file-ids", ids: ["fil_1"] }))).toBe(
      true,
    );
    expect(hasCheckData(fullTab())).toBe(true);
  });

  it("knows whether the full report is saved, for Discard and the leave prompt", () => {
    expect(discardState(INITIAL_STATE)).toBe("none");
    const shown = journeyReducer(INITIAL_STATE, { type: "report", report: report(3) });
    expect(hasFullReport(shown)).toBe(true);
    expect(reportUnsaved(shown)).toBe(true);
    expect(discardState(shown)).toBe("unsaved");
    const saved = journeyReducer(shown, { type: "saved", revision: 3 });
    expect(discardState(saved)).toBe("saved");
    const newer = journeyReducer(saved, { type: "report", report: report(4) });
    expect(reportUnsaved(newer)).toBe(true);
  });
});

describe("endTab", () => {
  it.each([
    ["ended", "/?end=ended"],
    ["discarded", "/?end=discarded"],
    ["discarded-deleting", "/?end=discarded-deleting"],
    ["done", "/?end=done"],
    ["done-deleting", "/?end=done-deleting"],
  ] as const)("loads %s at %s", (view, target) => {
    const replace = jest.fn();
    endTab(view, { wipe: jest.fn(), replace });
    expect(replace).toHaveBeenCalledWith(target);
    expect(endTarget(view)).toBe(target);
  });

  it("loads / for a tab that knew no session", () => {
    const replace = jest.fn();
    endTab(undefined, { wipe: jest.fn(), replace });
    expect(replace).toHaveBeenCalledWith("/");
  });

  it("wipes, revokes the object URLs, removes the prompt and stops timers before the load", () => {
    const order: string[] = [];
    const revoke = jest.fn((url: string) => order.push(`revoke ${url}`));
    URL.revokeObjectURL = revoke;
    trackObjectUrl("blob:one");
    trackObjectUrl("blob:two");
    revokeObjectUrl("blob:two");
    setLeavePromptRemover(() => order.push("prompt"));
    registerStopper(() => order.push("poll"));
    const unregistered = jest.fn();
    registerStopper(unregistered)();
    endTab("done", { wipe: () => order.push("wipe"), replace: (t) => order.push(`load ${t}`) });
    expect(order).toEqual([
      "revoke blob:two",
      "wipe",
      "revoke blob:one",
      "prompt",
      "poll",
      "load /?end=done",
    ]);
    expect(unregistered).not.toHaveBeenCalled();
    order.length = 0;
    endTab("ended", { wipe: () => order.push("wipe"), replace: (t) => order.push(`load ${t}`) });
    expect(order).toEqual(["wipe", "load /?end=ended"]);
  });
});

describe("JourneyProvider", () => {
  function Probe({ onValue }: { onValue: (v: JourneyContextValue) => void }) {
    const value = useJourney();
    useEffect(() => {
      onValue(value);
    });
    return null;
  }

  it("refuses useJourney outside the provider", () => {
    const spy = jest.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() => render(createElement(Probe, { onValue: () => undefined }))).toThrow(
      /inside JourneyProvider/,
    );
    spy.mockRestore();
  });

  it("gives each instance its own state: two providers share nothing", () => {
    let a: JourneyContextValue | undefined;
    let b: JourneyContextValue | undefined;
    render(
      createElement(
        "div",
        null,
        createElement(JourneyProvider, null, createElement(Probe, { onValue: (v) => (a = v) })),
        createElement(JourneyProvider, null, createElement(Probe, { onValue: (v) => (b = v) })),
      ),
    );
    act(() => a!.dispatch({ type: "check-file-ids", ids: ["fil_A"] }));
    expect(a!.state.checkFileIds).toEqual(["fil_A"]);
    expect(b!.state.checkFileIds).toEqual([]);
  });

  it("wipes bill data on pagehide and runs the handlers of each page event", () => {
    let v: JourneyContextValue | undefined;
    const shown = jest.fn();
    function Listener() {
      useJourneyEvent("pageshow", shown);
      return null;
    }
    render(
      createElement(
        JourneyProvider,
        null,
        createElement(Probe, { onValue: (x) => (v = x) }),
        createElement(Listener),
      ),
    );
    act(() => {
      v!.dispatch({ type: "notice-seen" });
      v!.dispatch({ type: "report", report: report(1) });
    });
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
      window.dispatchEvent(new Event("pageshow"));
    });
    expect(v!.state.report).toBeUndefined();
    expect(v!.state.noticeSeen).toBe(true);
    expect(shown).toHaveBeenCalledTimes(1);
  });

  it("marks the tab not visible as soon as it is hidden", () => {
    let v: JourneyContextValue | undefined;
    render(createElement(JourneyProvider, null, createElement(Probe, { onValue: (x) => (v = x) })));
    act(() => v!.dispatch({ type: "visible", value: true }));
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(v!.state.visibleSinceLoad).toBe(false);
    Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
  });

  it("starts the loaded screen's first reads once, from its first effect", () => {
    const reads = jest.fn();
    const unregister = registerScreenReads("/report", reads);
    const { rerender } = render(createElement(JourneyProvider, null, null));
    rerender(createElement(JourneyProvider, null, null));
    expect(reads).toHaveBeenCalledTimes(1);
    unregister();
  });

  /** A provider whose fetch answers every call 401, as api() reads it (jsdom has no fetch). */
  function mountWith401() {
    const replace = jest.fn();
    let v: JourneyContextValue | undefined;
    globalThis.fetch = jest.fn(async () => ({
      ok: false,
      status: 401,
      headers: new Headers(),
      text: async () => JSON.stringify({ code: "SESSION_INVALID", message: "x" }),
    })) as unknown as typeof fetch;
    render(
      createElement(
        JourneyProvider,
        { replace } as unknown as JourneyProviderProps,
        createElement(Probe, { onValue: (x) => (v = x) }),
      ),
    );
    return { replace, journey: () => v! };
  }

  it("ends the tab at / on a 401 before it knows a session", async () => {
    const { replace } = mountWith401();
    await act(async () => {
      await api("GET", "/api/case").catch(() => undefined);
    });
    expect(replace.mock.calls).toEqual([["/"]]);
    jest.restoreAllMocks();
  });

  it("ends the tab as 'ended' on a 401 once it knows a live session", async () => {
    const { replace, journey } = mountWith401();
    act(() => journey().dispatch({ type: "session-known", value: "live" }));
    await act(async () => {
      await api("GET", "/api/case").catch(() => undefined);
    });
    expect(replace.mock.calls).toEqual([["/?end=ended"]]);
    jest.restoreAllMocks();
  });

  it("ends only once: a second 401 after the ending loads nothing more", async () => {
    const { replace, journey } = mountWith401();
    act(() => journey().dispatch({ type: "session-known", value: "live" }));
    await act(async () => {
      await api("GET", "/api/case").catch(() => undefined);
      await api("GET", "/api/case").catch(() => undefined);
    });
    expect(replace.mock.calls).toEqual([["/?end=ended"]]);
    jest.restoreAllMocks();
  });
});

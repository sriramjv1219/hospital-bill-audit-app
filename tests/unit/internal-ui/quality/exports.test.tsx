/**
 * @jest-environment jsdom
 */
// internal-ui code-generation Step 43 (W19; S19; NFR1.6): the bill list's browser checks, the
// export poller on a fake clock (reads only while building and visible, stops otherwise), the
// seven state texts, part downloads only when ready, part 1's step-up and NOT_FOUND. Synthetic IDs.
import "@testing-library/jest-dom";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import {
  checkBillIds,
  EXPORT_STATES,
  partFileName,
  POLL_MS,
  sizeText,
  STATE_TEXT,
  toExportView,
} from "@/units/internal-ui/quality/exports";
import {
  EXPORTS_PATH,
  ExportPage,
  refusedBills,
  startRefusalText,
} from "@/units/internal-ui/quality/ExportPage";
import { useExportState } from "@/units/internal-ui/quality/useExportState";
import { forgetTaken, stepUpAddress } from "@/units/internal-ui/stepup/useStepUp";
import { t } from "@/text/catalogue";
import { fakeClient, ready, refused, type Handler } from "../fakeClient";

const EXPORT_ID = "exp_SyntheticExportAAAAAAA";
const BILL_A = "tbl_SyntheticBillAAAAAAAAA";
const BILL_B = "tbl_SyntheticBillBBBBBBBBB";
const SHA = "a".repeat(64);
const view = (state: string, extra: Record<string, unknown> = {}) => ({
  exportId: EXPORT_ID,
  state,
  bills: 2,
  partsServed: [],
  ...extra,
});
const READY = view("ready", {
  sizeBytes: 5_500_000,
  partCount: 2,
  sha256: SHA,
  expiresAt: "2026-12-24T05:30:00.000Z",
});

/** A page whose visibility a test sets, with its listeners. */
function fakeDoc(initial: DocumentVisibilityState = "visible") {
  const listeners = new Set<() => void>();
  const doc = {
    visibilityState: initial,
    addEventListener: (_: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
  };
  return {
    doc: doc as unknown as Document,
    set(state: DocumentVisibilityState) {
      doc.visibilityState = state;
      for (const fn of listeners) fn();
    },
    listeners,
  };
}

/** Timers a test runs by hand: `due()` lists the waits, `fire()` runs the next. */
function fakeTimers() {
  const timers = new Map<number, { run: () => void; ms: number }>();
  let n = 0;
  return {
    setTimer: (run: () => void, ms: number) => {
      n += 1;
      timers.set(n, { run, ms });
      return n;
    },
    clearTimer: (h: unknown) => timers.delete(h as number),
    due: () => [...timers.values()].map((x) => x.ms),
    async fire() {
      const [id, timer] = [...timers.entries()][0]!;
      timers.delete(id);
      await act(async () => {
        timer.run();
      });
    },
  };
}

beforeEach(() => {
  window.sessionStorage.clear();
  forgetTaken();
});

describe("the bill list", () => {
  it("takes one test-bill ID per line, blank lines ignored", () => {
    expect(checkBillIds(`${BILL_A}\n\n ${BILL_B} \r\n`)).toEqual({
      ok: true,
      testBillIds: [BILL_A, BILL_B],
    });
  });

  it("refuses an empty list, a wrong ID, a repeat and more than 500 bills", () => {
    expect(checkBillIds(" \n")).toEqual({ ok: false, text: t("internal.exports.need-bills") });
    expect(checkBillIds(`${BILL_A}\nnope`)).toEqual({
      ok: false,
      text: "Line 2 is not a test bill ID.",
    });
    expect(checkBillIds(`${BILL_A}\n${BILL_A}`)).toEqual({
      ok: false,
      text: "Line 2 repeats a bill that is already listed.",
    });
    const many = Array.from({ length: 501 }, () => BILL_A).join("\n");
    expect(checkBillIds(many)).toEqual({ ok: false, text: "An export takes at most 500 bills." });
  });
});

describe("the export state", () => {
  it("reads a well-formed answer and drops anything else", () => {
    expect(toExportView(READY)).toEqual(expect.objectContaining({ state: "ready", partCount: 2 }));
    expect(toExportView({ ...READY, state: "odd" })).toBeUndefined();
    expect(toExportView({ ...READY, exportId: "exp_x" })).toBeUndefined();
    expect(toExportView({ ...READY, sha256: "zz", partCount: 9999 })).toEqual(
      expect.not.objectContaining({ sha256: expect.anything(), partCount: expect.anything() }),
    );
  });

  it("has a text for each of the seven states, and names sizes and parts", () => {
    expect(EXPORT_STATES).toHaveLength(7);
    for (const s of EXPORT_STATES) expect(t(STATE_TEXT[s])).not.toBe("");
    expect(sizeText(5_500)).toBe("5.5 kB");
    expect(sizeText(5_500_000)).toBe("5.5 MB");
    expect(sizeText(2_100_000_000)).toBe("2.1 GB");
    expect(partFileName(7)).toBe("test-set-export-part-007.tar");
  });

  it("words the refusals whose own text would mislead here", () => {
    expect(startRefusalText(refused({ code: "ALREADY_IN_FORCE", status: 409 }))).toBe(
      t("internal.exports.already"),
    );
    expect(
      startRefusalText(
        refused({ code: "EXPORT_TOO_LARGE", details: { sizeBytes: 2_200_000_000 } }),
      ),
    ).toBe("This selection is about 2.2 GB, over the 2 GiB limit. Choose fewer bills.");
    expect(startRefusalText(refused({ code: "EXPORT_TOO_LARGE" }))).toBeUndefined();
    expect(refusedBills(refused({ details: { testBillIds: [BILL_A, "<x>", 3] } }))).toEqual([
      BILL_A,
    ]);
    expect(refusedBills(undefined)).toEqual([]);
  });
});

describe("the poller (NFR1.6, fake clock)", () => {
  const states =
    (list: string[]): Handler =>
    (_o, n) =>
      ready(view(list[Math.min(n, list.length) - 1]!));

  it("reads every 10 s while building and visible, then stops at the first other state", async () => {
    const timers = fakeTimers();
    const page = fakeDoc();
    const fake = fakeClient({
      "GET /exports/{exportId}": states(["building", "building", "ready"]),
    });
    const deps = { doc: page.doc, setTimer: timers.setTimer, clearTimer: timers.clearTimer };
    const { result } = renderHook(() => useExportState(EXPORT_ID, fake.client, deps));
    await waitFor(() => expect(result.current.view?.state).toBe("building"));
    expect(timers.due()).toEqual([POLL_MS]);
    await timers.fire();
    await waitFor(() => expect(result.current.reads).toBe(2));
    await timers.fire();
    await waitFor(() => expect(result.current.view?.state).toBe("ready"));
    expect(timers.due()).toEqual([]);
    expect(fake.callsOf("GET /exports/{exportId}")).toHaveLength(3);
  });

  it("stops while the page is hidden and starts again when it is visible", async () => {
    const timers = fakeTimers();
    const page = fakeDoc();
    const fake = fakeClient({ "GET /exports/{exportId}": states(["building"]) });
    const deps = { doc: page.doc, setTimer: timers.setTimer, clearTimer: timers.clearTimer };
    const { result } = renderHook(() => useExportState(EXPORT_ID, fake.client, deps));
    await waitFor(() => expect(result.current.reads).toBe(1));
    act(() => page.set("hidden"));
    expect(timers.due()).toEqual([]);
    act(() => page.set("visible"));
    expect(timers.due()).toEqual([POLL_MS]);
    await timers.fire();
    await waitFor(() => expect(result.current.reads).toBe(2));
  });

  it("does not start on a hidden page, stops on a refusal, and cleans up on leaving", async () => {
    const timers = fakeTimers();
    const page = fakeDoc("hidden");
    const fake = fakeClient({
      "GET /exports/{exportId}": (_o, n) =>
        n === 1 ? ready(view("building")) : refused({ status: 404, code: "NOT_FOUND" }),
    });
    const deps = { doc: page.doc, setTimer: timers.setTimer, clearTimer: timers.clearTimer };
    const { result, unmount } = renderHook(() => useExportState(EXPORT_ID, fake.client, deps));
    await waitFor(() => expect(result.current.reads).toBe(1));
    expect(timers.due()).toEqual([]);
    act(() => page.set("visible"));
    await timers.fire();
    await waitFor(() => expect(result.current.error?.code).toBe("NOT_FOUND"));
    expect(timers.due()).toEqual([]);
    act(() => page.set("visible"));
    expect(timers.due()).toEqual([]);
    unmount();
    expect(page.listeners.size).toBe(0);
  });

  it("reads nothing until an export is open", () => {
    const fake = fakeClient({});
    const { result } = renderHook(() => useExportState(undefined, fake.client));
    expect(result.current).toEqual({ reads: 0 });
    expect(fake.calls).toHaveLength(0);
  });
});

describe("ExportPage", () => {
  const typeBills = (text: string) =>
    fireEvent.change(screen.getByTestId("export-bill-ids"), { target: { value: text } });

  it("starts an export after the browser checks, then shows its building state", async () => {
    const timers = fakeTimers();
    const page = fakeDoc();
    const fake = fakeClient({
      "POST /exports": () => ready({ exportId: EXPORT_ID }, 202),
      "GET /exports/{exportId}": () => ready(view("building")),
    });
    render(
      <ExportPage
        client={fake.client}
        poller={{ doc: page.doc, setTimer: timers.setTimer, clearTimer: timers.clearTimer }}
      />,
    );
    const start = screen.getByRole("button", { name: t("internal.exports.start") });
    expect(start).toBeDisabled();
    typeBills(`${BILL_A}\nnope`);
    expect(screen.getByTestId("action-disabled-reason")).toHaveTextContent("Line 2");
    typeBills(`${BILL_A}\n${BILL_B}`);
    fireEvent.click(start);
    expect(await screen.findByTestId("export-state-text")).toHaveTextContent(
      t("internal.exports.building"),
    );
    expect(fake.callsOf("POST /exports")[0]!.body).toEqual({ testBillIds: [BILL_A, BILL_B] });
    expect(screen.queryByTestId("export-parts")).toBeNull();
  });

  it("asks for a step-up with nothing kept, then says to type the bills again", async () => {
    const navigate = jest.fn();
    const fake = fakeClient({
      "POST /exports": () => refused({ status: 401, code: "STEP_UP_REQUIRED", kind: "step-up" }),
    });
    const { unmount } = render(<ExportPage client={fake.client} navigate={navigate} />);
    typeBills(BILL_A);
    fireEvent.click(screen.getByRole("button", { name: t("internal.exports.start") }));
    fireEvent.click(await screen.findByRole("button", { name: t("internal.step-up.button") }));
    expect(navigate).toHaveBeenCalledWith(stepUpAddress(EXPORTS_PATH));
    expect(window.sessionStorage.getItem(`hbc-stepup:${EXPORTS_PATH}`)).not.toContain(BILL_A);
    unmount();
    forgetTaken();
    render(<ExportPage client={fake.client} navigate={navigate} />);
    expect(screen.getByTestId("action-notice")).toHaveTextContent(t("internal.exports.again"));
    expect(screen.getByTestId("export-bill-ids")).toHaveValue("");
  });

  it("shows the refused bills and its own text for an export already open", async () => {
    const fake = fakeClient({
      "POST /exports": (_o, n) =>
        n === 1
          ? refused({ code: "VALIDATION_FAILED", details: { testBillIds: [BILL_B] } })
          : refused({ status: 409, code: "ALREADY_IN_FORCE" }),
    });
    render(<ExportPage client={fake.client} />);
    typeBills(`${BILL_A}\n${BILL_B}`);
    const start = screen.getByRole("button", { name: t("internal.exports.start") });
    fireEvent.click(start);
    expect(await screen.findByTestId("export-refused-bills")).toHaveTextContent(BILL_B);
    fireEvent.click(start);
    await waitFor(() =>
      expect(screen.getByTestId("error-summary")).toHaveTextContent(t("internal.exports.already")),
    );
    expect(screen.queryByText("A residency decision is already in force.")).toBeNull();
  });

  it("S19: an export withdrawn while ready shows the withdrawn text and no part links", async () => {
    const fake = fakeClient({ "GET /exports/{exportId}": () => ready(view("withdrawn")) });
    render(<ExportPage client={fake.client} />);
    fireEvent.change(screen.getByTestId("export-open-id"), { target: { value: EXPORT_ID } });
    fireEvent.click(screen.getByRole("button", { name: t("internal.exports.open-button") }));
    expect(await screen.findByTestId("export-state-text")).toHaveTextContent(
      "A bill in this export was withdrawn, so the export was closed. Start a new export.",
    );
    expect(screen.queryByTestId("export-parts")).toBeNull();
  });

  it("opens an export by ID only, and says when it is not yours", async () => {
    const fake = fakeClient({
      "GET /exports/{exportId}": () => refused({ status: 404, code: "NOT_FOUND" }),
    });
    render(<ExportPage client={fake.client} />);
    fireEvent.change(screen.getByTestId("export-open-id"), { target: { value: "exp_bad" } });
    fireEvent.click(screen.getByRole("button", { name: t("internal.exports.open-button") }));
    expect(screen.getByText(t("internal.exports.bad-export-id"))).toBeInTheDocument();
    expect(fake.calls).toHaveLength(0);
    fireEvent.change(screen.getByTestId("export-open-id"), { target: { value: EXPORT_ID } });
    fireEvent.click(screen.getByRole("button", { name: t("internal.exports.open-button") }));
    expect(await screen.findByText(t("internal.exports.not-yours"))).toBeInTheDocument();
  });

  it("offers part downloads when ready, saves bytes, and asks for a step-up on part 1", async () => {
    const navigate = jest.fn();
    const saved: string[] = [];
    const fake = fakeClient({
      "GET /exports/{exportId}": () => ready(READY),
      "GET /exports/{exportId}/parts/{n}": (o) =>
        o.params?.n === 1
          ? refused({ status: 401, code: "STEP_UP_REQUIRED", kind: "step-up" })
          : ready(new Blob(["synthetic part"])),
    });
    render(
      <ExportPage
        client={fake.client}
        navigate={navigate}
        downloadDeps={{
          createUrl: () => "blob:x",
          revokeUrl: () => undefined,
          click: (_h, name) => saved.push(name),
        }}
      />,
    );
    fireEvent.change(screen.getByTestId("export-open-id"), { target: { value: EXPORT_ID } });
    fireEvent.click(screen.getByRole("button", { name: t("internal.exports.open-button") }));
    expect(await screen.findByTestId("export-sha")).toHaveTextContent(SHA);
    expect(screen.getByText("5.5 MB")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("export-part-2"));
    await waitFor(() => expect(saved).toEqual(["test-set-export-part-002.tar"]));
    expect(screen.getByTestId("export-part-2")).toHaveTextContent("(saved)");
    expect(fake.callsOf("GET /exports/{exportId}/parts/{n}")[0]).toEqual(
      expect.objectContaining({ binary: true, params: { exportId: EXPORT_ID, n: 2 } }),
    );
    fireEvent.click(screen.getByTestId("export-part-1"));
    fireEvent.click(await screen.findByRole("button", { name: t("internal.step-up.button") }));
    expect(navigate).toHaveBeenCalledWith(stepUpAddress(EXPORTS_PATH));
  });

  it("hands a session end on from a part or the state read", async () => {
    const fake = fakeClient({
      "GET /exports/{exportId}": () =>
        refused({ status: 401, code: "NOT_SIGNED_IN", kind: "session-ended" }),
    });
    render(<ExportPage client={fake.client} />);
    fireEvent.change(screen.getByTestId("export-open-id"), { target: { value: EXPORT_ID } });
    fireEvent.click(screen.getByRole("button", { name: t("internal.exports.open-button") }));
    expect(await screen.findByTestId("session-ended")).toBeInTheDocument();
  });
});

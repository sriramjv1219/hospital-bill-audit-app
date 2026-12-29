/**
 * @jest-environment jsdom
 */
// family-ui code generation Step 42 (W22; US7.1, US7.2 family part, US6.3; BR7.6, BR9.5, BR9.6,
// BR12.2, BR2.10; S27, S37; AC7.1.1 to AC7.1.5): M10 against a fake family API. Synthetic data only.
import "@testing-library/jest-dom";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { TEXT } from "@/text/catalogue";
import type { CaseView } from "@/contracts/types/shapes";
import type { JourneyContextValue } from "@/units/family-ui/journey/JourneyProvider";
import { FinishScreen, offersInsuranceCheck } from "@/units/family-ui/screens/finish/FinishScreen";
import { fullReport } from "../../../fixtures/synthetic/family-ui/reports";
import { progress } from "../journey/loaderHarness";
import { FakeApi, failWith, renderScreen } from "./screenHarness";

const mockRouter = { push: jest.fn(), replace: jest.fn() };
jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  usePathname: () => "/finish",
}));

class FakeBroadcast {
  static posted: unknown[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  postMessage(message: unknown) {
    FakeBroadcast.posted.push(message);
  }
  close() {}
}

function caseWith(mode: string): CaseView {
  return {
    billStageMismatch: false,
    paymentMode: { value: mode, confidence: 1, confirmed: true },
  } as CaseView;
}

let fake: FakeApi;
beforeEach(() => {
  FakeBroadcast.posted = [];
  (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel = FakeBroadcast;
  mockRouter.replace.mockReset();
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  });
  fake = new FakeApi()
    .on("GET /api/case", { status: 200, body: caseWith("self-pay") })
    .on("POST /api/session/finish", { status: 202, body: { deleted: true } })
    .on("POST /api/storage-consent", { status: 204 })
    .on("POST /api/insurance-interest", { status: 204 })
    .install();
});
afterEach(() => {
  fake.restore();
  delete (globalThis as { BroadcastChannel?: unknown }).BroadcastChannel;
});

function mount(options: { saved?: boolean; report?: boolean; replace?: jest.Mock } = {}) {
  const report = fullReport();
  let journey!: JourneyContextValue;
  const replace = options.replace ?? jest.fn();
  renderScreen(<FinishScreen />, {
    replace,
    onJourney: (j) => (journey = j),
    actions:
      options.report === false
        ? []
        : [
            { type: "report", report },
            ...(options.saved ? [{ type: "saved" as const, revision: report.revision }] : []),
          ],
  });
  return { journey: () => journey, replace };
}

describe("M10 Before you go", () => {
  it("draws the heading, the save action first in focus, and Finish", async () => {
    mount();
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent(
      TEXT["family.finish.heading"],
    );
    const save = screen.getByTestId("finish-download-pdf");
    expect(save).toHaveTextContent(TEXT["family.finish.save-or-share"]);
    await waitFor(() => expect(save).toHaveFocus());
    expect(screen.getByTestId("finish-save-note")).toHaveTextContent(
      TEXT["family.finish.save-note"],
    );
    expect(screen.getByTestId("finish-finish")).toHaveTextContent(TEXT["family.finish.finish"]);
  });

  it("offers the storage question for a full report only, with neither answer chosen", async () => {
    mount();
    const yes = await screen.findByTestId("finish-storage-yes");
    const no = screen.getByTestId("finish-storage-no");
    expect(yes.className).toBe(no.className);
    expect(yes).not.toHaveAttribute("aria-pressed");
    fireEvent.click(yes);
    expect(await screen.findByTestId("finish-storage-thanks")).toBeInTheDocument();
    expect(fake.sent("POST", "/api/storage-consent").map((r) => r.body)).toEqual([{ keep: true }]);
  });

  it("sends {keep: false} for No thanks", async () => {
    mount();
    fireEvent.click(await screen.findByTestId("finish-storage-no"));
    await screen.findByTestId("finish-storage-thanks");
    expect(fake.sent("POST", "/api/storage-consent").map((r) => r.body)).toEqual([{ keep: false }]);
  });

  it("hides the storage question on a 403 and shows an error on other failures", async () => {
    fake.on("POST /api/storage-consent", [
      failWith(500, "INTERNAL"),
      failWith(403, "GATE_NOT_PASSED"),
    ]);
    mount();
    fireEvent.click(await screen.findByTestId("finish-storage-yes"));
    expect(await screen.findByTestId("finish-storage-failed")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("finish-storage-yes"));
    await waitFor(() => expect(screen.queryByTestId("finish-storage")).toBeNull());
  });

  it("shows no storage question without a full report", async () => {
    fake.on("GET /api/progress", failWith(404, "NOT_FOUND"));
    mount({ report: false });
    await screen.findByTestId("finish-finish");
    await act(async () => undefined);
    expect(screen.queryByTestId("finish-storage")).toBeNull();
  });

  it("S27: a self-pay stay shows no Insurance Check", async () => {
    mount();
    await screen.findByTestId("finish-finish");
    await waitFor(() => expect(fake.sent("GET", "/api/case")).toHaveLength(1));
    await act(async () => undefined);
    expect(screen.queryByTestId("finish-insurance")).toBeNull();
  });

  it.each(["cashless", "reimbursement"])(
    "a %s stay offers the Insurance Check, sent once",
    async (mode) => {
      fake.on("GET /api/case", { status: 200, body: caseWith(mode) });
      mount();
      fireEvent.click(await screen.findByTestId("finish-insurance-want"));
      expect(await screen.findByTestId("finish-insurance-thanks")).toHaveTextContent(
        TEXT["family.finish.insurance-thanks"],
      );
      expect(screen.queryByTestId("finish-insurance-want")).toBeNull();
      expect(fake.sent("POST", "/api/insurance-interest")).toHaveLength(1);
      expect(fake.sent("POST", "/api/insurance-interest")[0]!.body).toBeUndefined();
    },
  );

  it("offersInsuranceCheck reads the payment mode only", () => {
    expect(offersInsuranceCheck(undefined)).toBe(false);
    expect(offersInsuranceCheck(caseWith("self-pay"))).toBe(false);
    expect(offersInsuranceCheck(caseWith("cashless"))).toBe(true);
  });
});

describe("Finish and its reminder (AC7.1.1 to AC7.1.5)", () => {
  it("an unsaved report is reminded first; cancel sends nothing", async () => {
    const { replace } = mount();
    fireEvent.click(await screen.findByTestId("finish-finish"));
    expect(await screen.findByTestId("finish-reminder-text")).toHaveTextContent(
      TEXT["family.finish.unsaved"],
    );
    expect(screen.getByTestId("finish-reminder-save-download-pdf")).toBeInTheDocument();
    expect(screen.getByTestId("finish-reminder-confirm")).toHaveTextContent(
      TEXT["family.finish.without-saving"],
    );
    fireEvent.click(screen.getByTestId("finish-reminder-cancel"));
    await waitFor(() => expect(screen.queryByTestId("finish-reminder")).toBeNull());
    expect(fake.sent("POST", "/api/session/finish")).toHaveLength(0);
    expect(replace).not.toHaveBeenCalled();
  });

  it("Finish without saving ends with the Done view and posts 'ended' once", async () => {
    const { replace } = mount();
    fireEvent.click(await screen.findByTestId("finish-finish"));
    fireEvent.click(await screen.findByTestId("finish-reminder-confirm"));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/?end=done"));
    expect(FakeBroadcast.posted).toEqual(["ended"]);
  });

  it("a saved report finishes at once; `deleted` false gives the being-deleted view", async () => {
    fake.on("POST /api/session/finish", { status: 202, body: { deleted: false } });
    const { replace } = mount({ saved: true });
    fireEvent.click(await screen.findByTestId("finish-finish"));
    await waitFor(() => expect(replace).toHaveBeenCalledWith("/?end=done-deleting"));
    expect(screen.queryByTestId("finish-reminder")).toBeNull();
  });

  it("a failed finish ends nothing and posts nothing", async () => {
    fake.on("POST /api/session/finish", failWith(503, "STORE_UNAVAILABLE"));
    const { replace } = mount({ saved: true });
    fireEvent.click(await screen.findByTestId("finish-finish"));
    expect(await screen.findByTestId("finish-failed")).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
    expect(FakeBroadcast.posted).toEqual([]);
  });

  it("S37: a reload reads the report again, shows the storage question and reminds", async () => {
    const report = fullReport();
    fake
      .on("GET /api/progress", {
        status: 200,
        body: progress({ jobState: "completed", reportReady: true }),
      })
      .on("GET /api/report", { status: 200, body: report });
    const { journey } = mount({ report: false });
    expect(await screen.findByTestId("finish-storage-yes")).toBeInTheDocument();
    expect(journey().state.report?.revision).toBe(report.revision);
    fireEvent.click(screen.getByTestId("finish-finish"));
    expect(await screen.findByTestId("finish-reminder")).toBeInTheDocument();
  });

  it("goes to /consent when the gates are not passed", async () => {
    fake.on("GET /api/progress", failWith(403, "GATE_NOT_PASSED"));
    mount({ report: false });
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith("/consent"));
  });
});

/**
 * @jest-environment jsdom
 */
// family-ui code generation Steps 33 and 41 (W16 step 5, W22 step 1; BR7.2, BR7.5, BR7.9): where
// the save action shows, its wording in each place it sits, the out-of-date line, the first focus
// on M10, and what the report PDF is given from the store. Synthetic reports only.
import "@testing-library/jest-dom";
import { act, screen, waitFor } from "@testing-library/react";
import { TEXT } from "@/text/catalogue";
import type { JourneyContextValue } from "@/units/family-ui/journey/JourneyProvider";
import { INITIAL_STATE, journeyReducer } from "@/units/family-ui/journey/store";
import { pdfOptionsOf, SaveBar, saveReady } from "@/units/family-ui/pdf/SaveBar";
import { fullReport, letter } from "../../../fixtures/synthetic/family-ui/reports";
import { FakeApi, renderScreen } from "../screens/screenHarness";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  usePathname: () => "/report",
}));

function setWide(wide: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({ matches: wide, addEventListener() {}, removeEventListener() {} }),
  });
}

let fake: FakeApi;
beforeEach(() => {
  fake = new FakeApi().install();
  setWide(false);
});
afterEach(() => fake.restore());

describe("saveReady (BR7.2)", () => {
  it("is true only for a full report with every part ready", () => {
    expect(saveReady(fullReport())).toBe(true);
    expect(saveReady(undefined)).toBe(false);
    expect(saveReady(fullReport({ purpose: "first-look" }))).toBe(false);
    expect(saveReady(fullReport({ stillChecking: ["checks"] }))).toBe(false);
    expect(saveReady(fullReport({ deskStillChecking: true }))).toBe(false);
  });
});

describe("pdfOptionsOf (BR7.9)", () => {
  const report = fullReport({ revision: 2 });
  const pack = {
    evidenceIndex: [],
    letters: [letter()],
    ladder: report.nextSteps.ladder,
  };
  const withPack = (revision: number) => ({ ...fullReport({ revision }), disputePack: pack });

  it("adds the dispute pack read for the revision shown, and the edited letters only", () => {
    let state = journeyReducer(INITIAL_STATE, { type: "report", report });
    state = journeyReducer(state, { type: "dispute-pack", report: withPack(2) });
    state = journeyReducer(state, {
      type: "letter",
      letterType: "billing-query-list",
      memo: { letter: letter(), edited: "Edited (made up)" },
    });
    state = journeyReducer(state, {
      type: "letter",
      letterType: "itemised-bill-request",
      memo: { letter: letter("itemised-bill-request") },
    });
    expect(pdfOptionsOf(state, report)).toEqual({
      disputePack: pack,
      editedLetters: { "billing-query-list": "Edited (made up)" },
    });
  });

  it("leaves out a dispute pack read for another revision, and adds nothing when nothing is held", () => {
    let state = journeyReducer(INITIAL_STATE, { type: "report", report });
    expect(pdfOptionsOf(state, report)).toEqual({});
    state = journeyReducer(state, { type: "dispute-pack", report: withPack(1) });
    expect(pdfOptionsOf(state, report)).toEqual({});
  });
});

describe("SaveBar", () => {
  it("draws nothing until the report is ready", () => {
    renderScreen(<SaveBar />, {
      actions: [{ type: "report", report: fullReport({ stillChecking: ["summary"] }) }],
    });
    expect(screen.queryByTestId("report-save-bar")).toBeNull();
  });

  it("reads 'Save or share' on a phone and 'Download' on a desktop, with the note", async () => {
    const view = renderScreen(<SaveBar />, {
      actions: [{ type: "report", report: fullReport() }],
    });
    expect(screen.getByTestId("report-download-pdf")).toHaveTextContent(
      TEXT["family.report.save-or-share"],
    );
    expect(screen.getByTestId("report-save-note")).toHaveTextContent(
      TEXT["family.report.save-note"],
    );
    view.unmount();
    setWide(true);
    renderScreen(<SaveBar testIdPrefix="letters" />, {
      actions: [{ type: "report", report: fullReport() }],
    });
    await waitFor(() =>
      expect(screen.getByTestId("letters-download-pdf")).toHaveTextContent(
        TEXT["family.report.download"],
      ),
    );
  });

  it("uses M10's wording as the first focus target (W22 step 1)", async () => {
    renderScreen(<SaveBar testIdPrefix="finish" variant="finish" focusOnShow />, {
      actions: [{ type: "report", report: fullReport() }],
    });
    const button = screen.getByTestId("finish-download-pdf");
    expect(button).toHaveTextContent(TEXT["family.finish.save-or-share"]);
    expect(screen.getByTestId("finish-save-note")).toHaveTextContent(
      TEXT["family.finish.save-note"],
    );
    await waitFor(() => expect(button).toHaveFocus());
  });

  it("reads 'Save or share first' in a reminder, with no note", () => {
    renderScreen(<SaveBar testIdPrefix="discard" variant="reminder" />, {
      actions: [{ type: "report", report: fullReport() }],
    });
    expect(screen.getByTestId("discard-download-pdf")).toHaveTextContent(
      TEXT["family.session.save-first"],
    );
    expect(screen.queryByTestId("discard-save-note")).toBeNull();
  });

  it("S17: says the report changed after saving when a newer revision arrives", () => {
    let journey!: JourneyContextValue;
    renderScreen(<SaveBar />, {
      actions: [
        { type: "report", report: fullReport({ revision: 1 }) },
        { type: "saved", revision: 1 },
      ],
      onJourney: (j) => (journey = j),
    });
    expect(screen.queryByTestId("report-save-out-of-date")).toBeNull();
    act(() => journey.dispatch({ type: "report", report: fullReport({ revision: 2 }) }));
    expect(screen.getByTestId("report-save-out-of-date")).toHaveTextContent(
      TEXT["family.report.changed-after-save"],
    );
  });

  it("does not load the PDF tool when the bar is drawn", () => {
    const load = jest.fn();
    renderScreen(<SaveBar loadPdf={load} />, {
      actions: [{ type: "report", report: fullReport() }],
    });
    expect(load).not.toHaveBeenCalled();
    expect(fake.requests).toHaveLength(0);
  });
});

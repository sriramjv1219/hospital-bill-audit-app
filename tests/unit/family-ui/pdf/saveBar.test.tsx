/**
 * @jest-environment jsdom
 */
// family-ui code generation Step 33 (W16 step 5; BR7.2, BR7.5; plan Q4 A): the interim save action
// with the walking skeleton's writer, loaded on the tap. Nothing is sent. Synthetic reports only.
import "@testing-library/jest-dom";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { TEXT } from "@/text/catalogue";
import type { JourneyContextValue } from "@/units/family-ui/journey/JourneyProvider";
import {
  INTERIM_PDF_FILE_NAME,
  SaveBar,
  saveBytes,
  saveReady,
  type LoadWriter,
} from "@/units/family-ui/pdf/SaveBar";
import { fullReport } from "../../../fixtures/synthetic/family-ui/reports";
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
let created: jest.Mock;
let revoked: jest.Mock;
beforeEach(() => {
  fake = new FakeApi().install();
  setWide(false);
  created = jest.fn(() => "blob:synthetic");
  revoked = jest.fn();
  Object.assign(URL, { createObjectURL: created, revokeObjectURL: revoked });
});
afterEach(() => {
  fake.restore();
  jest.useRealTimers();
});

const writer = (build = jest.fn(() => new Uint8Array([37, 80, 68, 70]))) => {
  const load: LoadWriter = jest.fn(async () => ({ buildReportPdf: build }));
  return { load, build };
};

describe("saveReady (BR7.2)", () => {
  it("is true only for a full report with every part ready", () => {
    expect(saveReady(fullReport())).toBe(true);
    expect(saveReady(undefined)).toBe(false);
    expect(saveReady(fullReport({ purpose: "first-look" }))).toBe(false);
    expect(saveReady(fullReport({ stillChecking: ["checks"] }))).toBe(false);
    expect(saveReady(fullReport({ deskStillChecking: true }))).toBe(false);
  });
});

describe("saveBytes", () => {
  it("clicks a temporary link with the file name and revokes the URL straight after", () => {
    jest.useFakeTimers();
    const click = jest.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    saveBytes(new Uint8Array([1]), "synthetic.pdf");
    expect(created).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
    expect(document.querySelector("a[download]")).toBeNull();
    jest.runAllTimers();
    expect(revoked).toHaveBeenCalledWith("blob:synthetic");
    click.mockRestore();
  });
});

describe("SaveBar", () => {
  it("draws nothing until the report is ready", () => {
    renderScreen(<SaveBar />, {
      actions: [{ type: "report", report: fullReport({ stillChecking: ["summary"] }) }],
    });
    expect(screen.queryByTestId("report-save-bar")).toBeNull();
  });

  it("reads 'Save or share' on a phone and 'Download' on a desktop, with the note", () => {
    renderScreen(<SaveBar />, { actions: [{ type: "report", report: fullReport() }] });
    expect(screen.getByTestId("report-download-pdf")).toHaveTextContent(
      TEXT["family.report.save-or-share"],
    );
    expect(screen.getByTestId("report-save-note")).toHaveTextContent(
      TEXT["family.report.save-note"],
    );
  });

  it("uses Download on a wide screen and its own test-ID prefix", async () => {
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

  it("loads the writer on the tap, saves the file, marks the revision saved, sends nothing", async () => {
    const click = jest.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const { load, build } = writer();
    let journey!: JourneyContextValue;
    renderScreen(<SaveBar loadWriter={load} />, {
      actions: [{ type: "report", report: fullReport({ revision: 2 }) }],
      onJourney: (j) => (journey = j),
    });
    expect(load).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("report-download-pdf"));
    expect(await screen.findByTestId("report-pdf-notice")).toHaveTextContent(
      TEXT["report.pdf-ready"],
    );
    expect(build).toHaveBeenCalledTimes(1);
    expect(click).toHaveBeenCalledTimes(1);
    expect(journey.state.save.savedRevision).toBe(2);
    expect(fake.requests).toHaveLength(0);
    expect(INTERIM_PDF_FILE_NAME).toMatch(/\.pdf$/);
    click.mockRestore();
  });

  it("says the PDF wasn't made when the writer fails", async () => {
    const { load } = writer(
      jest.fn(() => {
        throw new Error("synthetic");
      }),
    );
    let journey!: JourneyContextValue;
    renderScreen(<SaveBar loadWriter={load} />, {
      actions: [{ type: "report", report: fullReport() }],
      onJourney: (j) => (journey = j),
    });
    fireEvent.click(screen.getByTestId("report-download-pdf"));
    expect(await screen.findByTestId("report-pdf-notice")).toHaveTextContent(
      TEXT["family.pdf.build-failed"],
    );
    expect(journey.state.save.savedRevision).toBeUndefined();
  });

  it("says the report changed after saving when a newer revision arrives", async () => {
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
});

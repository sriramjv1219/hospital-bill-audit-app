/**
 * @jest-environment jsdom
 */
// family-ui code generation Step 41 (W20; US5.4, US5.11; BR7.3 to BR7.5; NFR8.4; S16, S17): the
// save flow loads the PDF module on the tap only; "Preparing your report" after 1 s; failure with
// "Try again" after 30 s or a writer error, a late result dropped; a phone that can share the file
// gets a "Share" button (cancel is not saved, a refusal downloads), anything else downloads through
// an object URL revoked straight after the click; a started download or a completed share marks the
// revision saved. Nothing is sent. Fake timers; synthetic reports and letters only.
import "@testing-library/jest-dom";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { TEXT } from "@/text/catalogue";
import type { JourneyContextValue } from "@/units/family-ui/journey/JourneyProvider";
import { SaveBar } from "@/units/family-ui/pdf/SaveBar";
import {
  canShareFile,
  downloadBlob,
  PREPARING_AFTER_MS,
  SAVE_TIMEOUT_MS,
  type PdfModule,
} from "@/units/family-ui/pdf/SaveFlow";
import { LetterEditor } from "@/units/family-ui/screens/letters/LetterEditor";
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

/** A controllable build: resolves or fails when the test says so. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const pdfBlob = () => new Blob(["%PDF-1.4 synthetic"], { type: "application/pdf" });

function fakePdf(build?: () => Promise<Blob>) {
  const mod: PdfModule = {
    buildReportPdf: jest.fn(build ?? (async () => pdfBlob())),
    buildLetterPdf: jest.fn(async () => pdfBlob()),
    reportFileName: () => "bill-check-2026-12-29.pdf",
    letterFileName: () => "letter-2026-12-29.pdf",
  };
  return { mod, load: jest.fn(async () => mod) };
}

let fake: FakeApi;
let created: jest.Mock;
let revoked: jest.Mock;
let clicked: { name: string; url: string; revokedBefore: boolean }[];
let share: jest.Mock | undefined;
let canShare: jest.Mock | undefined;

beforeEach(() => {
  fake = new FakeApi().install();
  setWide(false);
  created = jest.fn(() => "blob:synthetic");
  revoked = jest.fn();
  Object.assign(URL, { createObjectURL: created, revokeObjectURL: revoked });
  clicked = [];
  jest.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    clicked.push({
      name: this.download,
      url: this.href,
      revokedBefore: revoked.mock.calls.length > 0,
    });
  });
  share = undefined;
  canShare = undefined;
  Object.defineProperty(navigator, "share", { configurable: true, get: () => share });
  Object.defineProperty(navigator, "canShare", { configurable: true, get: () => canShare });
});
afterEach(() => {
  fake.restore();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

function renderBar(load: () => Promise<PdfModule>, revision = 3) {
  let journey!: JourneyContextValue;
  renderScreen(<SaveBar loadPdf={load} />, {
    actions: [{ type: "report", report: fullReport({ revision }) }],
    onJourney: (j) => (journey = j),
  });
  return () => journey;
}

describe("the tap", () => {
  it("loads the module, builds from the report in memory, downloads, marks saved, sends nothing", async () => {
    const { mod, load } = fakePdf();
    const journey = renderBar(load);
    fireEvent.click(screen.getByTestId("report-download-pdf"));
    expect(await screen.findByTestId("report-pdf-notice")).toHaveTextContent(
      TEXT["family.pdf.ready"],
    );
    expect(load).toHaveBeenCalledTimes(1);
    expect(mod.buildReportPdf).toHaveBeenCalledWith(
      expect.objectContaining({ revision: 3 }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(clicked).toEqual([
      { name: "bill-check-2026-12-29.pdf", url: "blob:synthetic", revokedBefore: false },
    ]);
    expect(revoked).toHaveBeenCalledWith("blob:synthetic");
    expect(journey().state.save.savedRevision).toBe(3);
    expect(fake.requests).toHaveLength(0);
  });

  it("announces 'Preparing your report' only after 1 s", async () => {
    jest.useFakeTimers();
    const pending = deferred<Blob>();
    const { load } = fakePdf(() => pending.promise);
    renderBar(load);
    fireEvent.click(screen.getByTestId("report-download-pdf"));
    await act(async () => jest.advanceTimersByTime(PREPARING_AFTER_MS - 1));
    expect(screen.getByTestId("report-pdf-preparing")).toHaveTextContent("");
    await act(async () => jest.advanceTimersByTime(1));
    expect(screen.getByTestId("report-pdf-preparing")).toHaveTextContent(
      TEXT["family.pdf.preparing"],
    );
    expect(screen.getByTestId("report-pdf-preparing")).toHaveAttribute("role", "status");
    expect(screen.getByTestId("report-download-pdf")).toHaveAttribute("aria-disabled", "true");
  });

  it("gives up after 30 s with 'Try again', and drops the late result", async () => {
    jest.useFakeTimers();
    const pending = deferred<Blob>();
    const { mod, load } = fakePdf(() => pending.promise);
    const journey = renderBar(load);
    fireEvent.click(screen.getByTestId("report-download-pdf"));
    await act(async () => jest.advanceTimersByTime(SAVE_TIMEOUT_MS));
    expect(screen.getByTestId("report-pdf-notice")).toHaveTextContent(
      TEXT["family.pdf.build-failed"],
    );
    const signal = (mod.buildReportPdf as jest.Mock).mock.calls[0][1].signal as AbortSignal;
    expect(signal.aborted).toBe(true);
    await act(async () => pending.resolve(pdfBlob()));
    expect(clicked).toHaveLength(0);
    expect(journey().state.save.savedRevision).toBeUndefined();
    expect(screen.getByTestId("report-pdf-try-again")).toBeInTheDocument();
  });

  it("shows the build failure when the writer throws, and 'Try again' builds again", async () => {
    let calls = 0;
    const { load } = fakePdf(async () => {
      calls += 1;
      if (calls === 1) throw new Error("synthetic writer failure");
      return pdfBlob();
    });
    const journey = renderBar(load);
    fireEvent.click(screen.getByTestId("report-download-pdf"));
    expect(await screen.findByTestId("report-pdf-notice")).toHaveTextContent(
      TEXT["family.pdf.build-failed"],
    );
    expect(journey().state.save.savedRevision).toBeUndefined();
    fireEvent.click(screen.getByTestId("report-pdf-try-again"));
    await waitFor(() => expect(journey().state.save.savedRevision).toBe(3));
    expect(clicked).toHaveLength(1);
  });

  it("names the connection when the module cannot be loaded", async () => {
    const load = jest.fn(async () => {
      throw new Error("synthetic chunk failure");
    });
    renderBar(load as unknown as () => Promise<PdfModule>);
    fireEvent.click(screen.getByTestId("report-download-pdf"));
    expect(await screen.findByTestId("report-pdf-notice")).toHaveTextContent(
      TEXT["family.pdf.load-failed"],
    );
  });
});

describe("share on a phone (AC5.11.1 to AC5.11.3)", () => {
  it("offers Share once built; a completed share marks the revision saved", async () => {
    canShare = jest.fn(() => true);
    share = jest.fn(async () => undefined);
    const { load } = fakePdf();
    const journey = renderBar(load);
    fireEvent.click(screen.getByTestId("report-download-pdf"));
    const shareButton = await screen.findByTestId("report-share");
    expect(clicked).toHaveLength(0);
    expect(journey().state.save.savedRevision).toBeUndefined();
    fireEvent.click(shareButton);
    await waitFor(() => expect(journey().state.save.savedRevision).toBe(3));
    const data = share.mock.calls[0][0] as { files: File[] };
    expect(data.files[0]!.name).toBe("bill-check-2026-12-29.pdf");
    expect(data.files[0]!.type).toBe("application/pdf");
  });

  it("S16: a cancelled share is not saved and keeps the Share button", async () => {
    canShare = jest.fn(() => true);
    share = jest.fn(async () => {
      throw Object.assign(new Error("cancelled"), { name: "AbortError" });
    });
    const { load } = fakePdf();
    const journey = renderBar(load);
    fireEvent.click(screen.getByTestId("report-download-pdf"));
    fireEvent.click(await screen.findByTestId("report-share"));
    await waitFor(() => expect(share).toHaveBeenCalledTimes(1));
    expect(journey().state.save.savedRevision).toBeUndefined();
    expect(screen.getByTestId("report-share")).toBeInTheDocument();
    expect(clicked).toHaveLength(0);
  });

  it("a refused share downloads instead", async () => {
    canShare = jest.fn(() => true);
    share = jest.fn(async () => {
      throw Object.assign(new Error("refused"), { name: "NotAllowedError" });
    });
    const { load } = fakePdf();
    const journey = renderBar(load);
    fireEvent.click(screen.getByTestId("report-download-pdf"));
    fireEvent.click(await screen.findByTestId("report-share"));
    await waitFor(() => expect(journey().state.save.savedRevision).toBe(3));
    expect(clicked).toHaveLength(1);
  });

  it("downloads when the browser cannot share files, and always on a desktop", async () => {
    canShare = jest.fn(() => false);
    share = jest.fn();
    const { load } = fakePdf();
    renderBar(load);
    fireEvent.click(screen.getByTestId("report-download-pdf"));
    await screen.findByTestId("report-pdf-notice");
    expect(clicked).toHaveLength(1);
    expect(share).not.toHaveBeenCalled();
  });
});

describe("the helpers", () => {
  it("downloadBlob clicks a temporary link and revokes its URL straight after the click", () => {
    downloadBlob(pdfBlob(), "synthetic.pdf");
    expect(created).toHaveBeenCalledTimes(1);
    expect(clicked).toEqual([
      { name: "synthetic.pdf", url: "blob:synthetic", revokedBefore: false },
    ]);
    expect(revoked).toHaveBeenCalledWith("blob:synthetic");
    expect(document.querySelector("a[download]")).toBeNull();
  });

  it("canShareFile is false without the share API or when canShare throws", () => {
    const file = new File([pdfBlob()], "x.pdf", { type: "application/pdf" });
    expect(canShareFile(file, {})).toBe(false);
    expect(canShareFile(file, { canShare: () => true })).toBe(false);
    expect(
      canShareFile(file, {
        canShare: () => {
          throw new TypeError("synthetic");
        },
        share: async () => undefined,
      }),
    ).toBe(false);
    expect(canShareFile(file, { canShare: () => true, share: async () => undefined })).toBe(true);
  });
});

describe("a letter's Download (W21 step 4)", () => {
  it("builds the letter with the family's edits, downloads it as letter-…pdf, even on a phone", async () => {
    canShare = jest.fn(() => true);
    share = jest.fn();
    const { mod, load } = fakePdf();
    renderScreen(<LetterEditor letterType="billing-query-list" title="Letter" loadPdf={load} />, {
      actions: [
        { type: "report", report: fullReport() },
        {
          type: "letter",
          letterType: "billing-query-list",
          memo: { letter: letter(), edited: "Edited body (made up)" },
        },
      ],
    });
    fireEvent.click(screen.getByTestId("letters-download"));
    await waitFor(() => expect(clicked).toHaveLength(1));
    expect(mod.buildLetterPdf).toHaveBeenCalledWith(
      letter(),
      "Edited body (made up)",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    expect(clicked[0]!.name).toBe("letter-2026-12-29.pdf");
    expect(share).not.toHaveBeenCalled();
    expect(fake.requests).toHaveLength(0);
  });
});

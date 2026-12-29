/**
 * @jest-environment jsdom
 */
// family-ui code generation Step 38 (W21; US5.10 part, US6.3; BR7.9, BR8.1 to BR8.3; BR11.2;
// AC6.3.2; S26): M9 against a fake family API, with the device wording check. Synthetic letters.
import "@testing-library/jest-dom";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { TEXT, tf } from "@/text/catalogue";
import { checkWording } from "@/units/findings-report/checkWording";
import type { JourneyContextValue } from "@/units/family-ui/journey/JourneyProvider";
import {
  copiedText,
  WORDING_MAX,
  WORDING_PAUSE_MS,
  wordingNotes,
} from "@/units/family-ui/screens/letters/LetterEditor";
import { LettersScreen } from "@/units/family-ui/screens/letters/LettersScreen";
import { fullReport, letter } from "../../../fixtures/synthetic/family-ui/reports";
import { FakeApi, failWith, renderScreen } from "./screenHarness";

const mockRouter = { push: jest.fn(), replace: jest.fn() };
jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  usePathname: () => "/report/letters",
}));

const LETTER = "/api/letters/billing-query-list";
const loadCheck = jest.fn(async () => checkWording);

let fake: FakeApi;
let writeText: jest.Mock;
beforeEach(() => {
  mockRouter.push.mockReset();
  mockRouter.replace.mockReset();
  loadCheck.mockClear();
  fake = new FakeApi().install();
  writeText = jest.fn(async () => undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
});
afterEach(() => {
  fake.restore();
  jest.useRealTimers();
});

async function shown(report = fullReport()) {
  let journey!: JourneyContextValue;
  renderScreen(<LettersScreen loadCheck={loadCheck} />, {
    actions: [{ type: "report", report }],
    onJourney: (j) => (journey = j),
  });
  await screen.findByTestId("letters-list");
  return () => journey;
}

function openLetter(type = "billing-query-list") {
  const details = screen.getByTestId(`letters-open-${type}`) as HTMLDetailsElement;
  details.open = true;
  fireEvent(details, new Event("toggle"));
}

describe("the page as given (BR8.1; AC6.3.2)", () => {
  it("lists the offered letters in order, the ladder, the no-contact line, tips and notes", async () => {
    await shown();
    expect(screen.getByTestId("letters-heading")).toHaveFocus();
    const list = screen.getByTestId("letters-list");
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((li) => li.dataset.testid),
    ).toEqual(["letters-letter-billing-query-list", "letters-letter-itemised-bill-request"]);
    expect(screen.getByTestId("letters-nppa")).toHaveTextContent("NPPA");
    expect(screen.getByTestId("letters-ladder")).toHaveTextContent("The billing desk");
    expect(screen.getByTestId("letters-no-contact")).toHaveTextContent(
      TEXT["family.letters.no-contact"],
    );
    expect(screen.getByTestId("letters-tips")).toHaveTextContent("estimate before admission");
    expect(screen.getByTestId("letters-complex")).toBeInTheDocument();
    expect(screen.getByTestId("letters-download-pdf")).toBeInTheDocument();
    expect(loadCheck).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("letters-back"));
    expect(mockRouter.push).toHaveBeenCalledWith("/report");
  });

  it("leaves out the NPPA pointer when the report has none", async () => {
    const report = fullReport();
    await shown({ ...report, nextSteps: { ...report.nextSteps, nppaPointer: undefined } });
    expect(screen.queryByTestId("letters-nppa")).toBeNull();
  });
});

describe("a letter (BR8.1 to BR8.3)", () => {
  it("opening it reads the letter once; edits stay in memory and are never sent", async () => {
    fake.on(`GET ${LETTER}`, { status: 200, body: letter() });
    const journey = await shown();
    openLetter();
    const area = await screen.findByTestId("letters-text");
    expect(area).toHaveValue(letter().body);
    expect(screen.getByTestId("letters-disclaimer")).toHaveTextContent(letter().disclaimer);
    fireEvent.change(area, { target: { value: "Dear desk, my own words." } });
    expect(journey().state.letters["billing-query-list"]?.edited).toBe("Dear desk, my own words.");
    const details = screen.getByTestId("letters-open-billing-query-list") as HTMLDetailsElement;
    details.open = false;
    fireEvent(details, new Event("toggle"));
    openLetter();
    expect(fake.sent("GET", LETTER)).toHaveLength(1);
    expect(fake.requests.map((r) => r.method)).toEqual(["GET"]);
  });

  it("S26: a word that may sound like an accusation gets a gentle note after a pause", async () => {
    fake.on(`GET ${LETTER}`, { status: 200, body: letter() });
    await shown();
    openLetter();
    const area = await screen.findByTestId("letters-text");
    jest.useFakeTimers();
    fireEvent.change(area, { target: { value: "This bill looks like a scam to me." } });
    expect(screen.getByTestId("letters-wording")).toBeEmptyDOMElement();
    act(() => {
      jest.advanceTimersByTime(WORDING_PAUSE_MS);
    });
    expect(screen.getByTestId("letters-wording")).toHaveTextContent(
      tf("family.letters.wording-note", { term: "scam" }),
    );
    // Copy is never blocked by a note.
    expect(screen.getByTestId("letters-copy")).toBeEnabled();
    expect(fake.sent("GET", LETTER)).toHaveLength(1);
    expect(fake.requests).toHaveLength(1);
  });

  it("Copy puts the edited body and the disclaimer on the clipboard and says so", async () => {
    fake.on(`GET ${LETTER}`, { status: 200, body: letter() });
    await shown();
    openLetter();
    const area = await screen.findByTestId("letters-text");
    fireEvent.change(area, { target: { value: "Edited body" } });
    fireEvent.click(screen.getByTestId("letters-copy"));
    await waitFor(() =>
      expect(screen.getByTestId("letters-copied")).toHaveTextContent(TEXT["family.letters.copied"]),
    );
    expect(writeText).toHaveBeenCalledWith(copiedText("Edited body", letter().disclaimer));
  });

  it("a failed copy says to select the text", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    fake.on(`GET ${LETTER}`, { status: 200, body: letter() });
    await shown();
    openLetter();
    await screen.findByTestId("letters-text");
    fireEvent.click(screen.getByTestId("letters-copy"));
    expect(await screen.findByTestId("letters-copy-failed")).toHaveTextContent(
      TEXT["family.letters.copy-failed"],
    );
  });

  it("a 422 says letters come once the full check has finished", async () => {
    fake.on(`GET ${LETTER}`, failWith(422, "NOT_READY"));
    await shown();
    openLetter();
    expect(await screen.findByTestId("letters-not-ready")).toHaveTextContent(
      TEXT["family.letters.not-ready"],
    );
  });

  it("any other failure offers Try again, which reads again", async () => {
    fake.on(`GET ${LETTER}`, [failWith(503, "STORE_UNAVAILABLE"), { status: 200, body: letter() }]);
    await shown();
    openLetter();
    fireEvent.click(await screen.findByTestId("letters-try-again"));
    await screen.findByTestId("letters-text");
    expect(fake.sent("GET", LETTER)).toHaveLength(2);
  });

  it("shows letter markup as text", async () => {
    fake.on(`GET ${LETTER}`, {
      status: 200,
      body: { ...letter(), body: "<script>alert(1)</script>", text: "<script>alert(1)</script>" },
    });
    await shown();
    openLetter();
    expect(await screen.findByTestId("letters-text")).toHaveValue("<script>alert(1)</script>");
    expect(document.querySelector("script")).toBeNull();
  });
});

describe("the wording helpers", () => {
  it("names each term once and gives up on a text over the limit", () => {
    expect(wordingNotes("fraud and FRAUD and fraud", checkWording)).toEqual([
      tf("family.letters.wording-note", { term: "fraud" }),
      tf("family.letters.wording-note", { term: "FRAUD" }),
    ]);
    expect(wordingNotes("Please do not pay this yet", checkWording)).toHaveLength(1);
    expect(wordingNotes("x".repeat(WORDING_MAX + 1), checkWording)).toEqual([
      TEXT["family.letters.too-long"],
    ]);
    expect(wordingNotes("fraud", undefined)).toEqual([]);
    expect(copiedText("Body", "Note")).toBe("Body\n\nNote");
  });
});

describe("the dispute pack (BR7.9)", () => {
  it("ticking reads GET /report?disputePack=true and holds it; unticking forgets it", async () => {
    fake.on("GET /api/report", { status: 200, body: fullReport({ revision: 1 }) });
    const journey = await shown();
    fireEvent.click(screen.getByTestId("letters-dispute-pack"));
    await waitFor(() => expect(journey().state.disputePack).toBeDefined());
    expect(fake.sent("GET", "/api/report")).toHaveLength(1);
    expect(screen.getByTestId("letters-dispute-pack")).toBeChecked();
    fireEvent.click(screen.getByTestId("letters-dispute-pack"));
    expect(journey().state.disputePack).toBeUndefined();
  });

  it("a failed read leaves it unticked with a message", async () => {
    fake.on("GET /api/report", failWith(503, "STORE_UNAVAILABLE"));
    await shown();
    fireEvent.click(screen.getByTestId("letters-dispute-pack"));
    await waitFor(() => expect(screen.getByTestId("letters-dispute-pack")).not.toBeChecked());
    expect(screen.getByText(TEXT["family.common.something-wrong"])).toBeInTheDocument();
  });
});

describe("a direct load of /report/letters (BR7.11)", () => {
  it("learns the report from the server", async () => {
    fake
      .on("GET /api/progress", {
        status: 200,
        body: {
          jobState: "completed",
          steps: [],
          reportReady: true,
          tooLong: false,
          firstLookReady: true,
          failedPages: 0,
        },
      })
      .on("GET /api/report", { status: 200, body: fullReport() });
    renderScreen(<LettersScreen loadCheck={loadCheck} />);
    expect(await screen.findByTestId("letters-list")).toBeInTheDocument();
  });

  it("shows a failure with Try again", async () => {
    fake.on("GET /api/progress", failWith(503, "STORE_UNAVAILABLE"));
    renderScreen(<LettersScreen loadCheck={loadCheck} />);
    expect(await screen.findByTestId("letters-load-failed")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("letters-load-try-again"));
    await waitFor(() => expect(fake.sent("GET", "/api/progress")).toHaveLength(2));
  });

  it("goes to consent behind the gate", async () => {
    fake.on("GET /api/progress", failWith(403, "GATE_NOT_PASSED"));
    renderScreen(<LettersScreen loadCheck={loadCheck} />);
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith("/consent"));
  });
});

/**
 * @jest-environment jsdom
 */
// family-ui code generation Step 34 (W18; BR7.7, BR7.10; OQ-FU5): M7, the finding panel, its marks
// and ratings against a fake family API. Synthetic findings only.
import "@testing-library/jest-dom";
import { createRef } from "react";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { FAMILY_VOCAB, TEXT } from "@/text/catalogue";
import { FamilyError } from "@/units/family-ui/api/errors";
import type { JourneyContextValue } from "@/units/family-ui/journey/JourneyProvider";
import {
  failureText,
  FindingPanel,
  RATINGS,
  reasonsOf,
} from "@/units/family-ui/screens/finding/FindingPanel";
import { finding, fullReport } from "../../../fixtures/synthetic/family-ui/reports";
import { FakeApi, failWith, renderScreen } from "./screenHarness";

jest.mock("next/navigation", () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
  usePathname: () => "/report",
}));

const F = finding(7, {
  evidence: [
    {
      lineId: "lin_0000000000000000000007" as never,
      locationText: "Bill SYN-1, page 2, line 7",
      textAsRead: "<b>OXYGEN</b> (made up)",
      amountText: "₹1,200",
      referenceText: "The hospital's own tariff",
    },
  ],
});
const REPORT = fullReport({ findings: [F] });
const MARK = `/api/findings/${F.findingId}/mark`;
const RATING = `/api/findings/${F.findingId}/rating`;

let fake: FakeApi;
beforeEach(() => {
  fake = new FakeApi().install();
  fake.on("GET /api/report", { status: 200, body: REPORT });
});
afterEach(() => fake.restore());

function panel(onClose = jest.fn(), finding = F) {
  let journey!: JourneyContextValue;
  const ref = createRef<HTMLHeadingElement>();
  renderScreen(
    <FindingPanel
      ref={ref}
      finding={finding}
      versions={REPORT.versions}
      headingLevel="h2"
      onClose={onClose}
    />,
    { actions: [{ type: "report", report: REPORT }], onJourney: (j) => (journey = j) },
  );
  return { journey: () => journey, ref, onClose };
}

describe("the finding as given (W18 step 2)", () => {
  it("draws the name, class, confidence, who to ask, the four sections and the details line", () => {
    const { ref } = panel();
    expect(screen.getByRole("heading", { level: 2, name: F.plainName })).toBe(ref.current);
    expect(screen.getByTestId("finding-class")).toHaveTextContent("Likely error");
    expect(screen.getByTestId("finding-confidence")).toHaveTextContent("High confidence");
    expect(screen.getByTestId("finding-who")).toHaveTextContent("Ask the hospital");
    for (const key of [
      "family.finding.what-it-is",
      "family.finding.what-we-noticed",
      "family.finding.why-wrong",
      "family.finding.what-to-do",
    ] as const) {
      expect(screen.getByRole("heading", { level: 3, name: TEXT[key] })).toBeInTheDocument();
    }
    expect(screen.getByTestId("finding-amount")).toHaveTextContent(
      "Amount potentially affected: ₹4,000",
    );
    expect(screen.getByTestId("finding-actions")).toHaveTextContent("The itemised bill");
    expect(screen.getByTestId("finding-details")).toHaveTextContent(
      "chk_syn-7 · syn-rules-1 · syn-text-1",
    );
  });

  it("shows evidence holding markup as text, and offers no 'See the bill line' (OQ-FU5)", () => {
    panel();
    const evidence = screen.getByTestId("finding-evidence");
    expect(evidence).toHaveTextContent("<b>OXYGEN</b> (made up)");
    expect(evidence.querySelector("b")).toBeNull();
    expect(screen.queryByText(/see the bill line/i)).toBeNull();
  });

  it("'Back to findings' calls the screen's close", () => {
    const { onClose } = panel();
    fireEvent.click(screen.getByTestId("finding-back"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("marks (BR7.7)", () => {
  it("'Will ask' sends PUT …/mark, then reads the report so the Top 3 and desk follow", async () => {
    fake.on(`PUT ${MARK}`, { status: 204 });
    panel();
    const marks = within(screen.getByTestId("finding-mark")).getAllByRole("radio");
    for (const m of marks) expect(m).not.toBeChecked();
    fireEvent.click(screen.getByTestId("finding-mark-will-ask"));
    expect(screen.getByTestId("finding-mark-will-ask")).toBeChecked();
    await waitFor(() => expect(fake.sent("GET", "/api/report")).toHaveLength(1));
    expect(fake.sent("PUT", MARK)[0]!.body).toEqual({ mark: "will-ask" });
  });

  it("a failed mark puts the control back and says it wasn't saved", async () => {
    fake.on(`PUT ${MARK}`, failWith(503, "STORE_UNAVAILABLE"));
    panel();
    fireEvent.click(screen.getByTestId("finding-mark-not-pursuing"));
    await waitFor(() =>
      expect(screen.getByTestId("finding-mark")).toHaveTextContent(
        TEXT["family.finding.save-failed"],
      ),
    );
    expect(screen.getByTestId("finding-mark-not-pursuing")).not.toBeChecked();
    expect(fake.sent("GET", "/api/report")).toHaveLength(0);
  });

  it("shows the report's own mark, and a 429 with the catalogue's rate text", async () => {
    fake.on(`PUT ${MARK}`, failWith(429, "RATE_LIMITED"));
    panel(jest.fn(), { ...F, mark: "will-ask" });
    expect(screen.getByTestId("finding-mark-will-ask")).toBeChecked();
    fireEvent.click(screen.getByTestId("finding-mark-not-pursuing"));
    await waitFor(() =>
      expect(screen.getByTestId("finding-mark")).toHaveTextContent(TEXT["error.rate-limited"]),
    );
    expect(screen.getByTestId("finding-mark-will-ask")).toBeChecked();
  });
});

describe("ratings (BR7.7; CN-27)", () => {
  it("'Helpful' sends the rating alone and offers no reason", async () => {
    fake.on(`PUT ${RATING}`, { status: 204 });
    const { journey } = panel();
    fireEvent.click(screen.getByTestId("finding-rating-helpful"));
    await waitFor(() => expect(fake.sent("PUT", RATING)).toHaveLength(1));
    expect(fake.sent("PUT", RATING)[0]!.body).toEqual({ rating: "helpful" });
    expect(screen.queryByTestId("finding-reason")).toBeNull();
    expect(journey().state.ratings[F.findingId]).toEqual({ rating: "helpful" });
  });

  it("'Wrong' offers that rating's reasons, and a reason is sent with it", async () => {
    fake.on(`PUT ${RATING}`, { status: 204 });
    panel();
    fireEvent.click(screen.getByTestId("finding-rating-wrong"));
    const select = await screen.findByTestId("finding-reason");
    const options = within(select)
      .getAllByRole("option")
      .map((o) => o.getAttribute("value"));
    expect(options).toEqual(["", ...FAMILY_VOCAB.ratingReasons.wrong]);
    fireEvent.change(select, { target: { value: "amount-wrong" } });
    await waitFor(() => expect(fake.sent("PUT", RATING)).toHaveLength(2));
    expect(fake.sent("PUT", RATING)[1]!.body).toEqual({
      rating: "wrong",
      fixedReason: "amount-wrong",
    });
  });

  it("'Clear my answer' sends DELETE and forgets the rating", async () => {
    fake.on(`PUT ${RATING}`, { status: 204 }).on(`DELETE ${RATING}`, { status: 204 });
    const { journey } = panel();
    fireEvent.click(screen.getByTestId("finding-rating-not-helpful"));
    await waitFor(() => expect(journey().state.ratings[F.findingId]).toBeDefined());
    await waitFor(() => expect(screen.getByTestId("finding-rating-clear")).toBeEnabled());
    fireEvent.click(screen.getByTestId("finding-rating-clear"));
    await waitFor(() => expect(fake.sent("DELETE", RATING)).toHaveLength(1));
    expect(journey().state.ratings[F.findingId]).toBeUndefined();
  });

  it("a failed rating puts the previous answer back with the catalogue text", async () => {
    fake.on(`PUT ${RATING}`, [{ status: 204 }, failWith(500, "INTERNAL")]);
    const { journey } = panel();
    fireEvent.click(screen.getByTestId("finding-rating-helpful"));
    await waitFor(() => expect(fake.sent("PUT", RATING)).toHaveLength(1));
    fireEvent.click(screen.getByTestId("finding-rating-wrong"));
    await waitFor(() =>
      expect(screen.getByTestId("finding-rating")).toHaveTextContent(
        TEXT["family.finding.save-failed"],
      ),
    );
    expect(journey().state.ratings[F.findingId]).toEqual({ rating: "helpful" });
  });
});

describe("the vocabulary and failure helpers", () => {
  it("has no reasons for Helpful and the contract's reasons for the other two", () => {
    expect(RATINGS).toEqual(["helpful", "not-helpful", "wrong"]);
    expect(reasonsOf("helpful")).toEqual([]);
    expect(reasonsOf("not-helpful")).toEqual(FAMILY_VOCAB.ratingReasons["not-helpful"]);
  });

  it("maps a 429 to the rate text and anything else to 'That wasn't saved'", () => {
    expect(failureText(new FamilyError("RATE_LIMITED", 429))).toBe(TEXT["error.rate-limited"]);
    expect(failureText(new FamilyError("NETWORK"))).toBe(TEXT["family.finding.save-failed"]);
    expect(failureText(new Error("x"))).toBe(TEXT["family.finding.save-failed"]);
  });
});

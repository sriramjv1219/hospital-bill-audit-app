/**
 * @jest-environment jsdom
 */
// family-ui code generation Step 29 (W14; US3.5 part; BR6.1, BR6.2, BR6.9; AC3.4.3; S15a, S30, S32,
// S33): M5, `caseBody` and the held-line answers against a fake family API. Synthetic values only.
import "@testing-library/jest-dom";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { CaseView, LineView } from "@/contracts/types/shapes";
import { TEXT, tf } from "@/text/catalogue";
import type { JourneyContextValue } from "@/units/family-ui/journey/JourneyProvider";
import { ddmmyyyyToIso } from "@/units/family-ui/lines/dates";
import { ConfirmScreen } from "@/units/family-ui/screens/confirm/ConfirmScreen";
import {
  caseBody,
  fieldProblem,
  formOf,
  formProblems,
  foundStage,
  notSure,
  type CaseForm,
} from "@/units/family-ui/screens/confirm/caseForm";
import {
  asReadAnswer,
  confirmable,
  heldFields,
  inputStart,
  lineAnswers,
  typedAnswer,
} from "@/units/family-ui/screens/confirm/lineAnswers";
import { FakeApi, failWith, renderScreen } from "./screenHarness";

const mockRouter = { push: jest.fn(), replace: jest.fn() };
jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  usePathname: () => "/confirm",
}));
jest.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, prefetch: _p, children, ...rest }: Record<string, unknown>) => {
    void _p;
    return (
      <a href={href as string} {...(rest as Record<string, string>)}>
        {children as React.ReactNode}
      </a>
    );
  },
}));

const sure = (value: string) => ({ value, confidence: 0.99, confirmed: false });

const CASE: CaseView = {
  hospitalName: sure("Synthetic Care Hospital"),
  hospitalCity: { value: "Pune", confidence: 0.4, confirmed: false },
  admissionDate: sure("2026-10-09"),
  admissionTime: sure("10:30"),
  dischargeDate: sure("2026-10-12"),
  treatmentType: sure("planned"),
  paymentMode: sure("cashless"),
  billStage: "at-discharge",
  billStageMismatch: false,
};

function line(over: Partial<Omit<LineView, "lineId">> & { lineId?: string } = {}): LineView {
  return {
    lineId: "lin_1" as LineView["lineId"],
    sourcePage: 2,
    originalDescription: "Room rent (made up)",
    category: "room",
    netAmount: sure("4000.00"),
    confirmed: false,
    toConfirm: true,
    correctedByUser: false,
    heldBy: [{ field: "netAmount", needsValue: false }],
    ...over,
  } as LineView;
}

function linesView(lines: LineView[], unreadLines: { sourcePage: number; reason: string }[] = []) {
  return {
    status: 200,
    body: { lines, toConfirm: lines.filter((l) => l.toConfirm).map((l) => l.lineId), unreadLines },
  };
}

const CHECKLIST = {
  status: 200,
  body: { present: [], missing: [], optional: [], pagePrompts: [] },
};
const EMPTY: CaseForm = formOf({ billStageMismatch: false });

let fake: FakeApi;
beforeEach(() => {
  mockRouter.push.mockReset();
  mockRouter.replace.mockReset();
  fake = new FakeApi().install();
  fake.on("GET /api/case", { status: 200, body: CASE }).on("GET /api/checklist", CHECKLIST);
});
afterEach(() => {
  fake.restore();
  jest.useRealTimers();
});

describe("caseBody and the case fields (BR6.1, BR6.2)", () => {
  it("converts 09/10/2026 to 2026-10-09 and sends only the filled fields, never a time", () => {
    expect(ddmmyyyyToIso("09/10/2026")).toBe("2026-10-09");
    const form = formOf(CASE);
    expect(form.admissionDate).toBe("09/10/2026");
    expect(caseBody(form)).toEqual({
      hospitalName: "Synthetic Care Hospital",
      hospitalCity: "Pune",
      admissionDate: "2026-10-09",
      dischargeDate: "2026-10-12",
      treatmentType: "planned",
      paymentMode: "cashless",
    });
    expect(caseBody(EMPTY)).toEqual({});
    expect(caseBody({ ...EMPTY, hospitalName: "  Trimmed  ", insurerOrTpa: "   " })).toEqual({
      hospitalName: "Trimmed",
    });
  });

  it("adds the bill stage only when the family confirms it on a mismatch", () => {
    expect(caseBody(EMPTY, "at-discharge")).toEqual({ billStage: "at-discharge" });
    expect(foundStage("still-in-hospital")).toBe("at-discharge");
    expect(foundStage("already-paid")).toBe("still-in-hospital");
  });

  it("checks dates, the discharge order and the text lengths", () => {
    expect(fieldProblem({ ...EMPTY, admissionDate: "31/02/2026" }, "admissionDate")).toBe(
      "family.confirm.need-date",
    );
    expect(
      fieldProblem(
        { ...EMPTY, admissionDate: "12/10/2026", dischargeDate: "09/10/2026" },
        "dischargeDate",
      ),
    ).toBe("family.confirm.discharge-before");
    expect(fieldProblem({ ...EMPTY, hospitalCity: "x".repeat(101) }, "hospitalCity")).toBe(
      "family.confirm.too-long",
    );
    expect(
      fieldProblem({ ...EMPTY, hospitalName: "x".repeat(200) }, "hospitalName"),
    ).toBeUndefined();
    expect(fieldProblem(EMPTY, "hospitalName")).toBeUndefined();
    expect(fieldProblem({ ...EMPTY, treatmentType: "planned" }, "treatmentType")).toBeUndefined();
    expect(formProblems({ ...EMPTY, admissionDate: "x", insurerOrTpa: "y".repeat(201) })).toEqual({
      admissionDate: "family.confirm.need-date",
      insurerOrTpa: "family.confirm.too-long",
    });
  });

  it("marks a low, unconfirmed value 'We weren't sure' and leaves out unknown choices", () => {
    expect(notSure(CASE, "hospitalCity")).toBe(true);
    expect(notSure(CASE, "hospitalName")).toBe(false);
    expect(
      notSure(
        { ...CASE, hospitalCity: { value: "Pune", confidence: 0.4, confirmed: true } },
        "hospitalCity",
      ),
    ).toBe(false);
    expect(formOf({ ...CASE, treatmentType: sure("surgery") }).treatmentType).toBe("");
  });
});

describe("the held-line answers (BR6.3, BR6.9)", () => {
  it("sends one value per held field in the fixed order, money in paise (S15a)", () => {
    const held = line({
      heldBy: [
        { field: "netAmount", needsValue: false },
        { field: "description", needsValue: false },
        { field: "quantity", needsValue: false },
      ],
      quantity: sure("2"),
    });
    expect(heldFields(held).map((h) => h.field)).toEqual(["description", "quantity", "netAmount"]);
    expect(lineAnswers(held, {})).toEqual({
      answers: [
        { field: "description", newValue: "Room rent (made up)" },
        { field: "quantity", newValue: "2" },
        { field: "netAmount", newValue: "400000" },
      ],
    });
  });

  it("confirms a line held only by its description with the text as read (S33)", () => {
    const held = line({
      originalDescription: "Inj. Xyz 2ml",
      heldBy: [{ field: "description", needsValue: false }],
    });
    expect(lineAnswers(held, {})).toEqual({
      answers: [{ field: "description", newValue: "Inj. Xyz 2ml" }],
    });
  });

  it("offers no 'This is right' for a description over 500 characters", () => {
    const long = line({
      originalDescription: "d".repeat(501),
      heldBy: [{ field: "description", needsValue: false }],
    });
    expect(confirmable(long, "description", false)).toBe(false);
    expect(inputStart(long, "description", false)).toBe("");
    expect(lineAnswers(long, {})).toEqual({
      problems: { description: "family.confirm.need-description" },
    });
    expect(lineAnswers(long, { description: "Short text" })).toEqual({
      answers: [{ field: "description", newValue: "Short text" }],
    });
  });

  it("asks for a typed value when the value could not be read, and checks it", () => {
    const unread = line({
      netAmount: { value: "1.250", confidence: 0.2, confirmed: false },
      heldBy: [{ field: "netAmount", needsValue: true }],
    });
    expect(asReadAnswer(unread, "netAmount")).toBeUndefined();
    expect(lineAnswers(unread, {})).toEqual({
      problems: { netAmount: "family.lines.need-number" },
    });
    expect(lineAnswers(unread, { netAmount: "₹1,250" })).toEqual({
      answers: [{ field: "netAmount", newValue: "125000" }],
    });
    expect(lineAnswers(unread, { netAmount: "-50" })).toEqual({
      answers: [{ field: "netAmount", newValue: "-5000" }],
    });
  });

  it("sends a changed value instead of the value as read", () => {
    expect(lineAnswers(line(), { netAmount: "1,840" })).toEqual({
      answers: [{ field: "netAmount", newValue: "184000" }],
    });
  });

  it.each([
    ["serviceDate", "09/10/2026", { value: "2026-10-09" }],
    ["serviceDate", "2026-10-09", { problem: "family.confirm.need-date" }],
    ["quantity", "1.5", { value: "1.5" }],
    ["quantity", "0", { problem: "family.lines.need-number" }],
    ["discount", "-5", { problem: "family.lines.need-number" }],
    ["description", "   ", { problem: "family.confirm.need-description" }],
    ["description", "x".repeat(501), { problem: "family.confirm.too-long" }],
  ] as const)("reads a typed %s of %j", (field, text, expected) => {
    expect(typedAnswer(field, text)).toEqual(expected);
  });

  it("shows a held date as DD/MM/YYYY and sends it as ISO", () => {
    const dated = line({
      serviceDate: sure("2026-10-09"),
      heldBy: [{ field: "serviceDate", needsValue: false }],
    });
    expect(inputStart(dated, "serviceDate", false)).toBe("09/10/2026");
    expect(lineAnswers(dated, {})).toEqual({
      answers: [{ field: "serviceDate", newValue: "2026-10-09" }],
    });
    expect(asReadAnswer(line(), "mrp")).toBeUndefined();
  });
});

describe("M5 confirm", () => {
  it("pre-fills the stay, sends the case and goes to /report (happy path)", async () => {
    fake.on("GET /api/lines", linesView([])).on("PUT /api/case", { status: 202 });
    let journey: JourneyContextValue | undefined;
    renderScreen(<ConfirmScreen />, { onJourney: (j) => (journey = j) });
    const name = await screen.findByTestId("confirm-field-hospitalName");
    expect(name).toHaveValue("Synthetic Care Hospital");
    expect(screen.getByTestId("confirm-field-admissionDate")).toHaveValue("09/10/2026");
    expect(screen.getByTestId("confirm-time-admissionDate")).toHaveTextContent(
      `10:30 ${TEXT["family.common.ist"]}`,
    );
    expect(screen.getByTestId("confirm-not-sure-hospitalCity")).toHaveTextContent(
      TEXT["family.common.not-sure"],
    );
    expect(screen.getByTestId("confirm-fill-in-insurerOrTpa")).toHaveTextContent(
      TEXT["family.common.please-fill-in"],
    );
    expect(screen.getByTestId("confirm-treatment-planned")).toBeChecked();
    expect(screen.queryByTestId("confirm-unclear")).not.toBeInTheDocument();
    fireEvent.change(screen.getByTestId("confirm-field-insurerOrTpa"), {
      target: { value: "Synthetic TPA" },
    });
    fireEvent.click(screen.getByTestId("confirm-submit"));
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith("/report"));
    expect(fake.sent("PUT", "/api/case")[0]!.body).toEqual({
      hospitalName: "Synthetic Care Hospital",
      hospitalCity: "Pune",
      admissionDate: "2026-10-09",
      dischargeDate: "2026-10-12",
      treatmentType: "planned",
      paymentMode: "cashless",
      insurerOrTpa: "Synthetic TPA",
    });
    expect(journey!.state.caseSubmitted).toBe(true);
  });

  it("shows 'We're still reading your bill' on a 409 and reads again (S30)", async () => {
    jest.useFakeTimers();
    fake.on("GET /api/lines", [failWith(409, "JOB_RUNNING"), linesView([])]);
    renderScreen(<ConfirmScreen />);
    await act(() => jest.advanceTimersByTimeAsync(0));
    expect(screen.getByTestId("confirm-still-reading")).toHaveTextContent(
      TEXT["family.confirm.still-reading"],
    );
    await act(() => jest.advanceTimersByTimeAsync(3_000));
    expect(screen.getByTestId("confirm-field-hospitalName")).toBeInTheDocument();
  });

  it("confirms a held line with one PATCH in paise and reads the lines again (S15a)", async () => {
    fake
      .on("GET /api/lines", [
        linesView([line()]),
        linesView([line({ toConfirm: false, heldBy: undefined, confirmed: true })]),
      ])
      .on("PATCH /api/lines/lin_1", { status: 202 });
    renderScreen(<ConfirmScreen />);
    const held = await screen.findByTestId("confirm-line");
    expect(screen.getByTestId("confirm-unclear")).toHaveTextContent(
      TEXT["family.confirm.unclear-heading-one"],
    );
    expect(within(held).getByTestId("confirm-line-held")).toHaveTextContent(
      tf("family.confirm.held-by", { fields: TEXT["family.confirm.field.netAmount"] }),
    );
    expect(within(held).getByTestId("confirm-line-value-netAmount")).toHaveTextContent("4,000");
    fireEvent.click(within(held).getByTestId("confirm-line-right"));
    expect(await within(held).findByTestId("confirm-line-confirmed")).toBeInTheDocument();
    expect(fake.sent("PATCH", "/api/lines/lin_1").map((r) => r.body)).toEqual([
      { field: "netAmount", newValue: "400000" },
    ]);
    await waitFor(() => expect(fake.sent("GET", "/api/lines")).toHaveLength(2));
  });

  it("shows the field's text under it for a problem or a 422, and the save text for other failures", async () => {
    fake
      .on("GET /api/lines", linesView([line()]))
      .on("PATCH /api/lines/lin_1", [
        failWith(422, "VALIDATION_FAILED"),
        failWith(500, "INTERNAL"),
      ]);
    renderScreen(<ConfirmScreen />);
    const held = await screen.findByTestId("confirm-line");
    const input = within(held).getByTestId("confirm-line-input-netAmount");
    fireEvent.change(input, { target: { value: "28k" } });
    expect(within(held).getByTestId("confirm-line-right")).toHaveTextContent(
      TEXT["family.lines.save"],
    );
    fireEvent.click(within(held).getByTestId("confirm-line-right"));
    expect(await within(held).findByText(TEXT["family.lines.need-number"])).toBeInTheDocument();
    expect(fake.sent("PATCH", "/api/lines/lin_1")).toHaveLength(0);
    fireEvent.change(input, { target: { value: "1,840" } });
    fireEvent.click(within(held).getByTestId("confirm-line-right"));
    expect(await within(held).findByText(TEXT["family.lines.need-number"])).toBeInTheDocument();
    expect(fake.sent("PATCH", "/api/lines/lin_1")[0]!.body).toEqual({
      field: "netAmount",
      newValue: "184000",
    });
    fireEvent.click(within(held).getByTestId("confirm-line-right"));
    expect(await within(held).findByText(TEXT["family.lines.save-failed"])).toBeInTheDocument();
    expect(input).toHaveValue("1,840");
  });

  it("asks before continuing with a line left, and 'Continue anyway' sends the case (S32)", async () => {
    fake.on("GET /api/lines", linesView([line()])).on("PUT /api/case", { status: 202 });
    renderScreen(<ConfirmScreen />);
    fireEvent.click(await screen.findByTestId("confirm-submit"));
    const dialog = await screen.findByTestId("confirm-left-dialog");
    expect(dialog).toHaveTextContent(TEXT["family.confirm.left-one"]);
    expect(fake.sent("PUT", "/api/case")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("confirm-left-dialog-confirm"));
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith("/report"));
    expect(fake.sent("PUT", "/api/case")).toHaveLength(1);
  });

  it("'Look now' closes the question and focuses the first held line", async () => {
    fake.on("GET /api/lines", linesView([line(), line({ lineId: "lin_2" })]));
    renderScreen(<ConfirmScreen />);
    fireEvent.click(await screen.findByTestId("confirm-submit"));
    expect(await screen.findByTestId("confirm-left-dialog")).toHaveTextContent(
      tf("family.confirm.left-many", { count: 2 }),
    );
    fireEvent.click(screen.getByTestId("confirm-left-dialog-cancel"));
    await waitFor(() =>
      expect(screen.queryByTestId("confirm-left-dialog")).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getAllByTestId("confirm-line-input-netAmount")[0]),
    );
  });

  it("stops on a field problem, focuses it and sends nothing", async () => {
    fake.on("GET /api/lines", linesView([]));
    renderScreen(<ConfirmScreen />);
    const date = await screen.findByTestId("confirm-field-dischargeDate");
    fireEvent.change(date, { target: { value: "01/10/2026" } });
    fireEvent.click(screen.getByTestId("confirm-submit"));
    expect(
      await screen.findByText(TEXT["family.confirm.discharge-before"], {
        selector: "p:not([role])",
      }),
    ).toBeInTheDocument();
    expect(document.activeElement).toBe(date);
    expect(fake.sent("PUT", "/api/case")).toHaveLength(0);
  });

  it("keeps the values when the save fails, and says the bill is still being read on a 409", async () => {
    fake
      .on("GET /api/lines", linesView([]))
      .on("PUT /api/case", [
        failWith(500, "INTERNAL"),
        failWith(409, "JOB_RUNNING"),
        failWith(422, "VALIDATION_FAILED"),
      ]);
    renderScreen(<ConfirmScreen />);
    const city = await screen.findByTestId("confirm-field-hospitalCity");
    fireEvent.change(city, { target: { value: "Nashik" } });
    fireEvent.click(screen.getByTestId("confirm-submit"));
    expect(await screen.findByTestId("confirm-message")).toBeInTheDocument();
    expect(city).toHaveValue("Nashik");
    fireEvent.click(screen.getByTestId("confirm-submit"));
    await waitFor(() =>
      expect(screen.getByTestId("confirm-message")).toHaveTextContent(
        TEXT["family.confirm.still-reading"],
      ),
    );
    fireEvent.click(screen.getByTestId("confirm-submit"));
    await waitFor(() =>
      expect(screen.getByTestId("confirm-message")).toHaveTextContent(
        TEXT["error.validation-failed"],
      ),
    );
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it("asks which stage is right on a mismatch and sends the confirmed stage", async () => {
    fake
      .on("GET /api/case", {
        status: 200,
        body: { ...CASE, billStage: "still-in-hospital", billStageMismatch: true },
      })
      .on("GET /api/lines", linesView([]))
      .on("PUT /api/case", { status: 202 });
    renderScreen(<ConfirmScreen />);
    const mismatch = await screen.findByTestId("confirm-mismatch");
    expect(mismatch).toHaveTextContent(TEXT["family.upload.stage.at-discharge"]);
    fireEvent.click(screen.getByTestId("confirm-mismatch-still-in-hospital"));
    fireEvent.click(screen.getByTestId("confirm-submit"));
    await waitFor(() => expect(fake.sent("PUT", "/api/case")).toHaveLength(1));
    expect(fake.sent("PUT", "/api/case")[0]!.body).toMatchObject({
      billStage: "still-in-hospital",
    });
    expect(fake.sent("PUT", "/api/case/bill-stage")).toHaveLength(0);
  });

  it("sends a changed stage first with PUT /case/bill-stage", async () => {
    fake
      .on("GET /api/lines", linesView([]))
      .on("PUT /api/case/bill-stage", { status: 204 })
      .on("PUT /api/case", { status: 202 });
    renderScreen(<ConfirmScreen />);
    fireEvent.click(await screen.findByTestId("confirm-stage-change"));
    fireEvent.click(screen.getByTestId("confirm-stage-already-paid"));
    fireEvent.click(screen.getByTestId("confirm-submit"));
    await waitFor(() => expect(fake.sent("PUT", "/api/case")).toHaveLength(1));
    expect(fake.requests.filter((r) => r.method === "PUT").map((r) => r.path)).toEqual([
      "/api/case/bill-stage",
      "/api/case",
    ]);
    expect(fake.sent("PUT", "/api/case")[0]!.body).not.toHaveProperty("billStage");
  });

  it("lists the unread lines with 'Leave it out' only, and opens all lines from here", async () => {
    fake.on("GET /api/lines", linesView([], [{ sourcePage: 3, reason: "Unclear print" }]));
    let journey: JourneyContextValue | undefined;
    renderScreen(<ConfirmScreen />, { onJourney: (j) => (journey = j) });
    const unread = await screen.findByTestId("confirm-unread");
    expect(unread).toHaveTextContent(tf("family.confirm.unread-heading", { count: 1 }));
    fireEvent.click(within(unread).getByTestId("confirm-unread-leave"));
    expect(within(unread).queryByTestId("confirm-unread-leave")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("confirm-see-all"));
    expect(mockRouter.push).toHaveBeenCalledWith("/report/lines");
    expect(journey!.state.linesReturnTo).toBe("/confirm");
  });

  it("shows the unreadable page prompts and skips a page with one call", async () => {
    fake
      .on("GET /api/lines", linesView([]))
      .on("GET /api/checklist", {
        status: 200,
        body: {
          present: [],
          missing: [],
          optional: [],
          pagePrompts: [
            { documentId: "doc_1", pageId: "pag_4", pageNumber: 4, prompt: "read-failed" },
            { documentId: "doc_1", prompt: "summary-bill" },
          ],
        },
      })
      .on("POST /api/pages/pag_4/skip", { status: 204 });
    renderScreen(<ConfirmScreen />);
    expect(await screen.findByTestId("upload-prompt-read-failed")).toBeInTheDocument();
    expect(screen.queryByTestId("upload-prompt-summary-bill")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("upload-prompt-skip"));
    await waitFor(() => expect(fake.sent("POST", "/api/pages/pag_4/skip")).toHaveLength(1));
  });

  it("shows a load failure with 'Try again', and goes to /consent on a gate", async () => {
    fake.on("GET /api/lines", [failWith(500, "INTERNAL"), linesView([])]);
    const first = renderScreen(<ConfirmScreen />);
    expect(await screen.findByTestId("confirm-load-failed")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("confirm-try-again"));
    expect(await screen.findByTestId("confirm-field-hospitalName")).toBeInTheDocument();
    first.unmount();
    fake.on("GET /api/case", failWith(403, "GATE_NOT_PASSED"));
    renderScreen(<ConfirmScreen />, { actions: [{ type: "notice-seen" }] });
    await waitFor(() => expect(mockRouter.replace).toHaveBeenCalledWith("/consent"));
  });
});

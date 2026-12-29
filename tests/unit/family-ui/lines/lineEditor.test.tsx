/**
 * @jest-environment jsdom
 */
// family-ui code generation Step 36 (W15; BR6.3, BR6.4, BR6.6, BR6.9; FD R-16; S12, S13, S15): the
// line editor, "This is right" and Undo on M6a against a fake family API. Synthetic lines only.
import "@testing-library/jest-dom";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import type { LineView } from "@/contracts/types/shapes";
import { TEXT } from "@/text/catalogue";
import type { JourneyContextValue } from "@/units/family-ui/journey/JourneyProvider";
import type { JourneyAction } from "@/units/family-ui/journey/store";
import { LinesScreen } from "@/units/family-ui/lines/LinesScreen";
import { billLine, linesOf, manyLines } from "../../../fixtures/synthetic/family-ui/reports";
import { FakeApi, failWith, renderScreen } from "../screens/screenHarness";

const mockRouter = { push: jest.fn(), replace: jest.fn() };
jest.mock("next/navigation", () => ({
  useRouter: () => mockRouter,
  usePathname: () => "/report/lines",
}));

const progress = {
  status: 200,
  body: {
    jobState: "running",
    steps: [],
    reportReady: true,
    tooLong: false,
    firstLookReady: true,
    failedPages: 0,
  },
};

let fake: FakeApi;
beforeEach(() => {
  mockRouter.push.mockReset();
  mockRouter.replace.mockReset();
  fake = new FakeApi().install();
});
afterEach(() => {
  fake.restore();
  jest.useRealTimers();
});

async function shown(
  lines: readonly LineView[] | undefined,
  options: { actions?: JourneyAction[] } = {},
) {
  // `undefined` keeps the GET /lines answers the test set itself.
  if (lines) fake.on("GET /api/lines", { status: 200, body: linesOf(lines) });
  let journey!: JourneyContextValue;
  renderScreen(<LinesScreen />, {
    actions: options.actions ?? [],
    onJourney: (j) => (journey = j),
  });
  await screen.findByTestId("lines-search");
  return () => journey;
}

describe("the line editor (S12, S15; BR6.3, BR6.9)", () => {
  function openEditor() {
    fireEvent.click(screen.getByTestId("lines-fix"));
    return screen.getByTestId("lines-editor");
  }

  it("S12 from the report: '1,840' is sent as 184000, then back to the report, updating", async () => {
    fake
      .on("GET /api/lines", [
        { status: 200, body: linesOf([billLine(1)]) },
        {
          status: 200,
          body: linesOf([
            billLine(1, {
              netAmount: { value: "1840.00", confidence: 1, confirmed: true },
              correctedByUser: true,
            }),
          ]),
        },
      ])
      .on("PATCH /api/lines/" + billLine(1).lineId, { status: 202 })
      .on("GET /api/progress", progress);
    const journey = await shown(undefined, {
      actions: [{ type: "lines-return-to", to: "/report" }],
    });
    openEditor();
    fireEvent.change(screen.getByTestId("lines-input-netAmount"), { target: { value: "1,840" } });
    fireEvent.click(screen.getByTestId("lines-save"));
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith("/report"));
    expect(fake.sent("PATCH", "/api/lines/" + billLine(1).lineId).map((r) => r.body)).toEqual([
      { field: "netAmount", newValue: "184000" },
    ]);
    expect(journey().state.waiting).toBe("updating");
    expect(journey().state.replacedValues[billLine(1).lineId]).toEqual({ netAmount: "400000" });
    expect(screen.getByTestId("lines-amount")).toHaveTextContent("₹1,840");
  });

  it("from confirm, a save goes back to confirm and shows no update", async () => {
    fake.on("PATCH /api/lines/" + billLine(1).lineId, { status: 202 });
    const journey = await shown([billLine(1)], {
      actions: [{ type: "lines-return-to", to: "/confirm" }],
    });
    expect(screen.getByTestId("lines-back")).toHaveTextContent(TEXT["family.lines.back-confirm"]);
    openEditor();
    fireEvent.change(screen.getByTestId("lines-input-unitRate"), { target: { value: "28,000" } });
    fireEvent.click(screen.getByTestId("lines-save"));
    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith("/confirm"));
    expect(fake.sent("PATCH", "/api/lines/" + billLine(1).lineId)[0]!.body).toEqual({
      field: "unitRate",
      newValue: "2800000",
    });
    expect(journey().state.waiting).not.toBe("updating");
    expect(fake.sent("GET", "/api/progress")).toHaveLength(0);
  });

  it("'28k' is refused: the message is shown and announced, focus moves there, nothing sent", async () => {
    await shown([billLine(1)]);
    openEditor();
    fireEvent.change(screen.getByTestId("lines-input-netAmount"), { target: { value: "28k" } });
    fireEvent.click(screen.getByTestId("lines-save"));
    const input = screen.getByTestId("lines-input-netAmount");
    expect(input).toHaveFocus();
    expect(screen.getByTestId("lines-editor")).toHaveTextContent(TEXT["family.lines.need-number"]);
    expect(screen.getByTestId("lines-editor-announce")).toHaveTextContent(
      TEXT["family.lines.need-number"],
    );
    expect(fake.sent("PATCH", "/api/lines/" + billLine(1).lineId)).toHaveLength(0);
  });

  it("offers gross amount, discount, tax and MRP only when the line has them", async () => {
    const extra = { value: "10.00", confidence: 0.99, confirmed: false };
    await shown([billLine(1, { tax: extra, mrp: extra })]);
    openEditor();
    expect(screen.getByTestId("lines-input-tax")).toBeInTheDocument();
    expect(screen.getByTestId("lines-input-mrp")).toBeInTheDocument();
    expect(screen.queryByTestId("lines-input-discount")).toBeNull();
    expect(screen.queryByTestId("lines-input-grossAmount")).toBeNull();
  });

  it("a 2,000-character line text opens cut to 500", async () => {
    await shown([billLine(1, { originalDescription: "C".repeat(2000) })]);
    openEditor();
    expect((screen.getByTestId("lines-input-description") as HTMLInputElement).value).toHaveLength(
      500,
    );
  });

  it("a 422 names its field; a failed save keeps the typed values", async () => {
    fake.on("PATCH /api/lines/" + billLine(1).lineId, [
      failWith(422, "VALIDATION_FAILED"),
      failWith(503, "STORE_UNAVAILABLE"),
    ]);
    await shown([billLine(1)]);
    openEditor();
    fireEvent.change(screen.getByTestId("lines-input-netAmount"), { target: { value: "1,840" } });
    fireEvent.click(screen.getByTestId("lines-save"));
    await waitFor(() =>
      expect(screen.getByTestId("lines-editor")).toHaveTextContent(
        TEXT["family.lines.need-number"],
      ),
    );
    fireEvent.change(screen.getByTestId("lines-input-netAmount"), { target: { value: "1,850" } });
    fireEvent.click(screen.getByTestId("lines-save"));
    expect(await screen.findByTestId("lines-save-failed")).toHaveTextContent(
      TEXT["family.lines.save-failed"],
    );
    expect(screen.getByTestId("lines-input-netAmount")).toHaveValue("1,850");
    expect(mockRouter.push).not.toHaveBeenCalled();
  });

  it("Cancel closes the editor and focus goes back to 'Fix this line'; no change closes too", async () => {
    await shown([billLine(1)]);
    openEditor();
    fireEvent.click(screen.getByTestId("lines-cancel"));
    expect(screen.queryByTestId("lines-editor")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("lines-fix")).toHaveFocus());
    openEditor();
    fireEvent.click(screen.getByTestId("lines-save"));
    expect(screen.queryByTestId("lines-editor")).toBeNull();
    expect(fake.requests.filter((r) => r.method === "PATCH")).toHaveLength(0);
  });
});

describe("Undo and 'This is right' (BR6.6)", () => {
  const id = billLine(1).lineId;

  it("Undo sends the replaced value back and is gone afterwards", async () => {
    fake.on(`PATCH /api/lines/${id}`, { status: 202 });
    const journey = await shown([billLine(1, { correctedByUser: true })], {
      actions: [{ type: "replaced-value", lineId: id, field: "netAmount", value: "400000" }],
    });
    fireEvent.click(screen.getByTestId("lines-undo"));
    await waitFor(() =>
      expect(screen.getByTestId("lines-status")).toHaveTextContent(TEXT["family.lines.undone"]),
    );
    expect(fake.sent("PATCH", `/api/lines/${id}`)[0]!.body).toEqual({
      field: "netAmount",
      newValue: "400000",
    });
    expect(journey().state.replacedValues[id]).toBeUndefined();
    expect(screen.queryByTestId("lines-undo")).toBeNull();
  });

  it("Undo is not offered when this tab holds no replaced value (after a reload)", async () => {
    await shown([billLine(1, { correctedByUser: true })]);
    expect(screen.getByTestId("lines-changed")).toBeInTheDocument();
    expect(screen.queryByTestId("lines-undo")).toBeNull();
  });

  it("a failed Undo says so on the card and keeps the value", async () => {
    fake.on(`PATCH /api/lines/${id}`, failWith(500, "INTERNAL"));
    const journey = await shown([billLine(1)], {
      actions: [{ type: "replaced-value", lineId: id, field: "netAmount", value: "400000" }],
    });
    fireEvent.click(screen.getByTestId("lines-undo"));
    expect(await screen.findByTestId("lines-card-error")).toHaveTextContent(
      TEXT["family.lines.save-failed"],
    );
    expect(journey().state.replacedValues[id]).toEqual({ netAmount: "400000" });
  });

  it("'This is right' sends the held value as read", async () => {
    const held = manyLines(6)[5]!;
    fake.on(`PATCH /api/lines/${held.lineId}`, { status: 202 });
    await shown([held]);
    fireEvent.click(screen.getByTestId("lines-right"));
    await waitFor(() => expect(fake.sent("PATCH", `/api/lines/${held.lineId}`)).toHaveLength(1));
    expect(fake.sent("PATCH", `/api/lines/${held.lineId}`)[0]!.body).toEqual({
      field: "netAmount",
      newValue: "400000",
    });
  });
});

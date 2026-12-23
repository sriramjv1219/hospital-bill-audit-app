/**
 * @jest-environment jsdom
 */
// internal-ui code-generation Step 35 (W9; S9, S15, S16; BR4.1 to BR4.4; NFR1.4): the label page's
// start (draft, own label or empty), the blind view of the other label, submit and its refusals,
// two tabs (DRAFT_STALE), the freeze (LABELS_COMPLETE), discard, a bill with no pages, and one row
// redrawn per keystroke. Every label value is made up.
import "@testing-library/jest-dom";
import { TextEncoder } from "node:util";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useReducer, type ReactNode } from "react";
import type { CallResult } from "@/units/internal-ui/api/ApiClient";
import { LabelForm } from "@/units/internal-ui/labelling/LabelForm";
import { draftOf, LabelPage, labellingOf, startOf } from "@/units/internal-ui/labelling/LabelPage";
import {
  emptyForm,
  labelledBillTemplate,
  labelReducer,
} from "@/units/internal-ui/labelling/labelState";
import { billPath } from "@/units/internal-ui/testset/bills";
import { errorText, t, tf } from "@/text/catalogue";
import { fakeClient, ready, refused, type Handler } from "../fakeClient";
import { COVERAGE } from "../testset/samples";

Object.assign(globalThis, { TextEncoder });

jest.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const ID = "tbl_PPPPPPPPPPPPPPPPPPPPPP";
const PAGE = billPath(ID, "label");
const labelling = (over: Record<string, unknown> = {}) => ({
  testBillId: ID,
  coverage: COVERAGE,
  pages: [1, 2],
  otherSubmitted: false,
  ...over,
});
const ownEnvelope = {
  schemaVersion: 1,
  labelledBill: { schemaVersion: 1, testBillId: ID },
  pageLines: [
    { pageNumber: 1, lines: [{ cells: [{ field: "amount", text: "own-value" }], features: [] }] },
    { pageNumber: 2, lines: [] },
  ],
  issueLabels: [],
};

function page(
  handlers: Partial<Record<string, Handler>>,
  props: { intervalMs?: number; reloadPage?: () => void } = {},
) {
  const fake = fakeClient({
    "GET /test-bills/{testBillId}/labelling": () => ready(labelling()),
    "GET /test-bills/{testBillId}/label-draft": () => ready({ revision: 0 }),
    "PUT /test-bills/{testBillId}/label-draft": () =>
      ready({ revision: 1, savedAt: "2026-12-23T06:00:00Z" }),
    "DELETE /test-bills/{testBillId}/label-draft": () => ready(undefined, 204),
    "POST /test-bills/{testBillId}/labels": () => ready(undefined, 201),
    ...handlers,
  } as never);
  render(<LabelPage testBillId={ID} pagePath={PAGE} client={fake.client} {...props} />);
  return fake;
}
const typeBill = (text = labelledBillTemplate(ID)) =>
  fireEvent.change(screen.getByLabelText(t("internal.label.bill")), { target: { value: text } });
const submit = () =>
  fireEvent.click(screen.getByRole("button", { name: t("internal.label.submit") }));

describe("reading the answers", () => {
  it("reads the labelling and draft answers field by field", () => {
    expect(labellingOf({ pages: [2, 1], otherSubmitted: "yes" })).toEqual({
      pages: [1, 2],
      otherSubmitted: false,
    });
    expect(
      labellingOf(labelling({ ownLabel: { submittedAt: "x", frozen: true, label: {} } })).own,
    ).toEqual({
      submittedAt: "x",
      frozen: true,
      label: {},
    });
    expect(draftOf({ revision: -1 })).toEqual({ revision: 0 });
    expect(draftOf({ revision: 3, savedAt: "s", draft: {} })).toEqual({
      revision: 3,
      savedAt: "s",
      draft: {},
    });
  });

  it("starts from the draft, else the own label, else empty", () => {
    const view = labellingOf(
      labelling({ ownLabel: { submittedAt: "x", frozen: false, label: ownEnvelope } }),
    );
    expect(startOf(view, { revision: 2, draft: { pageLines: [] } }).from).toBe("draft");
    expect(startOf(view, { revision: 0 }).from).toBe("own");
    expect(startOf(labellingOf(labelling()), { revision: 0 }).from).toBe("empty");
  });
});

describe("LabelPage", () => {
  it("starts empty, says the other person has not submitted, and shows the page beside the form", async () => {
    page({});
    expect(await screen.findByTestId("label-start")).toHaveTextContent(
      t("internal.label.from-empty"),
    );
    expect(screen.getByTestId("label-other")).toHaveTextContent(t("internal.label.other-no"));
    expect(screen.getByTestId("page-picture")).toBeInTheDocument();
    expect(screen.getByTestId("label-form")).toBeInTheDocument();
    expect(screen.getByTestId("draft-status")).toHaveTextContent(t("internal.draft.none"));
  });

  it("says the other person has submitted but shows none of their values (S9)", async () => {
    const fake = page({
      "GET /test-bills/{testBillId}/labelling": () => ready(labelling({ otherSubmitted: true })),
    });
    expect(await screen.findByTestId("label-other")).toHaveTextContent(
      t("internal.label.other-yes"),
    );
    expect(fake.calls.map((c) => c.key).sort()).toEqual([
      "GET /test-bills/{testBillId}/label-draft",
      "GET /test-bills/{testBillId}/labelling",
    ]);
  });

  it("opens from the draft with its saved time, else from the own label", async () => {
    page({
      "GET /test-bills/{testBillId}/label-draft": () =>
        ready({ revision: 4, savedAt: "2026-12-23T04:00:00Z", draft: ownEnvelope }),
    });
    expect(await screen.findByTestId("label-start")).toHaveTextContent(
      t("internal.label.from-draft"),
    );
    expect(screen.getByDisplayValue("own-value")).toBeInTheDocument();
    expect(screen.getByTestId("draft-status")).toHaveAttribute("data-state", "saved");
  });

  it("opens from the viewer's own submitted label", async () => {
    page({
      "GET /test-bills/{testBillId}/labelling": () =>
        ready(
          labelling({
            ownLabel: {
              labeller: "stf_x",
              submittedAt: "2026-12-20T00:00:00Z",
              frozen: false,
              label: ownEnvelope,
            },
          }),
        ),
    });
    expect(await screen.findByTestId("label-start")).toHaveTextContent(
      t("internal.label.from-own"),
    );
    expect(screen.getByDisplayValue("own-value")).toBeInTheDocument();
  });

  it("lists the form's problems before sending anything", async () => {
    const fake = page({});
    await screen.findByTestId("label-form");
    typeBill("not json");
    submit();
    expect(await screen.findByTestId("label-problems")).toHaveTextContent(
      t("internal.label.bill-json"),
    );
    expect(fake.callsOf("POST /test-bills/{testBillId}/labels")).toHaveLength(0);
  });

  it("submits the envelope and says whether the other person has submitted", async () => {
    const fake = page({});
    await screen.findByTestId("label-form");
    fireEvent.click(screen.getByRole("button", { name: t("internal.label.add-line") }));
    fireEvent.change(screen.getByLabelText(t("internal.label.cell-field-label")), {
      target: { value: "amount" },
    });
    fireEvent.change(screen.getByLabelText(t("internal.label.cell-text-label")), {
      target: { value: "100" },
    });
    typeBill();
    submit();
    expect(await screen.findByTestId("label-submitted")).toHaveTextContent(
      tf("internal.label.submitted", { other: t("internal.no") }),
    );
    const body = fake.callsOf("POST /test-bills/{testBillId}/labels")[0]!.body as {
      labels: { pageLines: unknown };
    };
    expect(body.labels.pageLines).toEqual([
      { pageNumber: 1, lines: [{ cells: [{ field: "amount", text: "100" }], features: [] }] },
      { pageNumber: 2, lines: [] },
    ]);
    expect(screen.getByTestId("draft-status")).toHaveAttribute("data-state", "none");
  });

  it("on LABELS_COMPLETE stops saving, discards the draft and links to reconciliation (S16)", async () => {
    const fake = page({
      "POST /test-bills/{testBillId}/labels": () =>
        refused({ status: 409, code: "LABELS_COMPLETE" }),
    });
    await screen.findByTestId("label-form");
    typeBill();
    submit();
    const frozen = await screen.findByTestId("label-frozen");
    expect(frozen).toHaveTextContent(t("internal.label.frozen"));
    expect(within(frozen).getByRole("link")).toHaveAttribute("href", billPath(ID, "reconcile"));
    expect(fake.callsOf("DELETE /test-bills/{testBillId}/label-draft")).toHaveLength(1);
    expect(screen.queryByTestId("label-form")).not.toBeInTheDocument();
  });

  it("shows the frozen text when the draft read says both labels are in, or the own label is frozen", async () => {
    page({
      "GET /test-bills/{testBillId}/label-draft": () =>
        refused({ status: 409, code: "LABELS_COMPLETE" }),
    });
    expect(await screen.findByTestId("label-frozen")).toBeInTheDocument();
  });

  it("shows a frozen own label as frozen", async () => {
    page({
      "GET /test-bills/{testBillId}/labelling": () =>
        ready(
          labelling({
            ownLabel: { submittedAt: "2026-12-20T00:00:00Z", frozen: true, label: ownEnvelope },
          }),
        ),
    });
    expect(await screen.findByTestId("label-frozen")).toBeInTheDocument();
  });

  it("stops saving on DRAFT_STALE with Reload, and locks the form (S15)", async () => {
    jest.useFakeTimers();
    try {
      const reloadPage = jest.fn();
      const fake = page(
        {
          "PUT /test-bills/{testBillId}/label-draft": () =>
            refused({ status: 409, code: "DRAFT_STALE" }),
        },
        { reloadPage },
      );
      await act(async () => {
        await Promise.resolve();
      });
      await screen.findByTestId("label-form");
      typeBill("{}");
      await act(async () => {
        jest.advanceTimersByTime(60_000);
      });
      expect(screen.getByTestId("draft-status")).toHaveTextContent(errorText("DRAFT_STALE"));
      typeBill('{"a":1}');
      await act(async () => {
        jest.advanceTimersByTime(120_000);
      });
      expect(fake.callsOf("PUT /test-bills/{testBillId}/label-draft")).toHaveLength(1);
      expect(screen.getByRole("button", { name: t("internal.label.submit") })).toBeDisabled();
      fireEvent.click(screen.getByRole("button", { name: t("internal.draft.reload") }));
      expect(reloadPage).toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("discards the draft after confirming, and empties the form", async () => {
    const fake = page({
      "GET /test-bills/{testBillId}/label-draft": () =>
        ready({ revision: 2, savedAt: "2026-12-23T04:00:00Z", draft: ownEnvelope }),
    });
    expect(await screen.findByDisplayValue("own-value")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: t("internal.draft.discard") }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: t("internal.draft.discard") }));
    await waitFor(() => expect(screen.queryByDisplayValue("own-value")).not.toBeInTheDocument());
    expect(fake.callsOf("DELETE /test-bills/{testBillId}/label-draft")).toHaveLength(1);
  });

  it("cannot be labelled while the bill has no pages (D4 item 2)", async () => {
    page({ "GET /test-bills/{testBillId}/labelling": () => ready(labelling({ pages: [] })) });
    expect(await screen.findByTestId("label-no-pages")).toHaveTextContent(
      t("internal.label.no-pages"),
    );
    expect(screen.getByRole("button", { name: t("internal.label.submit") })).toBeDisabled();
    expect(screen.getByTestId("page-viewer-empty")).toBeInTheDocument();
  });

  it("shows a refused read, such as a synthetic bill, with its catalogue text", async () => {
    page({
      "GET /test-bills/{testBillId}/labelling": () => refused({ code: "VALIDATION_FAILED" }),
    });
    expect(await screen.findByTestId("load-state-failed")).toHaveTextContent(
      errorText("VALIDATION_FAILED"),
    );
  });

  it("shows other submit refusals and the session end", async () => {
    let answer: CallResult = refused({ status: 409, code: "SAME_PERSON" });
    page({ "POST /test-bills/{testBillId}/labels": () => answer });
    await screen.findByTestId("label-form");
    typeBill();
    submit();
    expect(await screen.findByTestId("error-summary")).toHaveTextContent(errorText("SAME_PERSON"));
    answer = refused({ status: 401, code: "NOT_SIGNED_IN", kind: "session-ended" });
    submit();
    expect(await screen.findByTestId("session-ended")).toBeInTheDocument();
  });
});

describe("LabelForm", () => {
  function Harness({ onRowDraw }: { readonly onRowDraw: () => void }) {
    const [state, dispatch] = useReducer(labelReducer, emptyForm([1, 2]), (s) => {
      let next = s;
      for (let i = 0; i < 5; i += 1) next = labelReducer(next, { type: "add-line", page: 1 });
      return next;
    });
    return (
      <LabelForm
        testBillId={ID}
        pages={[1, 2]}
        state={state}
        dispatch={dispatch}
        shownPage={0}
        onShowPage={() => undefined}
        onRowDraw={onRowDraw}
      />
    );
  }

  it("redraws one row per keystroke", () => {
    const onRowDraw = jest.fn();
    render(<Harness onRowDraw={onRowDraw} />);
    expect(onRowDraw).toHaveBeenCalledTimes(5);
    onRowDraw.mockClear();
    fireEvent.change(screen.getAllByLabelText(t("internal.label.cell-text-label"))[2]!, {
      target: { value: "x" },
    });
    expect(onRowDraw).toHaveBeenCalledTimes(1);
  });

  it("shows one bill page at a time with page tabs", () => {
    const onShowPage = jest.fn();
    render(
      <LabelForm
        testBillId={ID}
        pages={[1, 2]}
        state={emptyForm([1, 2])}
        dispatch={jest.fn()}
        shownPage={1}
        onShowPage={onShowPage}
      />,
    );
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(2);
    expect(tabs[1]).toHaveAttribute("aria-selected", "true");
    fireEvent.click(tabs[0]!);
    expect(onShowPage).toHaveBeenCalledWith(0);
  });

  it("fills the labelled bill from the empty template only when it is empty", () => {
    const dispatch = jest.fn();
    render(
      <LabelForm
        testBillId={ID}
        pages={[1]}
        state={emptyForm([1])}
        dispatch={dispatch}
        shownPage={0}
        onShowPage={() => undefined}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: t("internal.label.bill-template") }));
    expect(dispatch).toHaveBeenCalledWith({ type: "bill", text: labelledBillTemplate(ID) });
  });

  it("dispatches cell, feature, line and issue edits", () => {
    const dispatch = jest.fn();
    const state = labelReducer(labelReducer(emptyForm([1]), { type: "add-line", page: 1 }), {
      type: "add-issue",
    });
    render(
      <LabelForm
        testBillId={ID}
        pages={[1]}
        state={state}
        dispatch={dispatch}
        shownPage={0}
        onShowPage={() => undefined}
      />,
    );
    fireEvent.change(screen.getByLabelText(t("internal.label.cell-field-label")), {
      target: { value: "rate" },
    });
    fireEvent.click(screen.getByLabelText("drug-line"));
    fireEvent.click(screen.getByRole("button", { name: t("internal.label.add-cell") }));
    fireEvent.click(screen.getByRole("button", { name: t("internal.label.remove-cell") }));
    fireEvent.click(screen.getByRole("button", { name: t("internal.label.remove-line") }));
    fireEvent.change(screen.getByLabelText(t("internal.label.issue-check")), {
      target: { value: "chk_los-01" },
    });
    fireEvent.change(screen.getByLabelText(t("internal.label.issue-lines")), {
      target: { value: "1:1" },
    });
    fireEvent.click(screen.getByRole("button", { name: t("internal.label.remove-issue") }));
    fireEvent.click(screen.getByRole("button", { name: t("internal.label.add-issue") }));
    expect(dispatch.mock.calls.map(([a]) => a.type)).toEqual([
      "cell",
      "feature",
      "add-cell",
      "remove-cell",
      "remove-line",
      "issue",
      "issue",
      "remove-issue",
      "add-issue",
    ]);
  });
});

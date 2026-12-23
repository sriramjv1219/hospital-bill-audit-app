/**
 * @jest-environment jsdom
 */
// internal-ui code-generation Step 24 (W7; I2; S7, S17, S20; BR3.3, BR3.4, BR3.6): the change list
// and the change page with approval and withdrawal. Synthetic data only.
import "@testing-library/jest-dom";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { ChangeListPage, targetsLine } from "@/units/internal-ui/rules/ChangeListPage";
import { APPROVE_ACTION, ChangePage } from "@/units/internal-ui/rules/ChangePage";
import {
  changeDetailOf,
  missingForApproval,
  sourceLink,
  toChangeView,
  toEditView,
  valueLine,
} from "@/units/internal-ui/rules/changes";
import { forgetTaken, stepUpAddress } from "@/units/internal-ui/stepup/useStepUp";
import { ADMIN_ID, fakeClient, OPS_ID, ready, refused } from "../fakeClient";

jest.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const ID = "chg_CCCCCCCCCCCCCCCCCCCCCC";
const PAGE = `/internal/rules/changes/${ID}`;
const change = (over: Record<string, unknown> = {}) => ({
  changeId: ID,
  kind: "library",
  status: "proposed",
  why: "Synthetic yearly update",
  source: "https://example.test/synthetic-list",
  proposedBy: OPS_ID,
  proposedAt: "2026-12-20T10:00:00.000Z",
  selfApproved: false,
  editCount: 1,
  targets: [{ targetType: "reference-item", targetKey: "gst-rate/k0", operation: "replace" }],
  ...over,
});
const edit = (position: number) => ({
  position,
  targetType: "reference-item",
  targetKey: `nppa-ceiling/k${position}`,
  operation: "replace",
  beforeRevision: 1,
  before: {
    revision: 1,
    ended: false,
    value: { value: { ceilingPaisePerUnit: 12_500_050 }, unit: "vial" },
    source: "Old list",
    effectiveFrom: "2026-01-01",
    owner: OPS_ID,
    reviewDate: "2027-01-01",
  },
  after: {
    value: { ceilingPaisePerUnit: 9950 },
    unit: "vial",
    source: "New list",
    effectiveFrom: "2026-04-01",
    owner: OPS_ID,
    reviewDate: "2027-04-01",
  },
});

beforeEach(() => {
  window.sessionStorage.clear();
  forgetTaken();
});

describe("change helpers", () => {
  it("reads changes and edits, dropping malformed ones", () => {
    expect(toChangeView(change())).toMatchObject({
      changeId: ID,
      editCount: 1,
      targets: [{ targetKey: "gst-rate/k0" }],
    });
    expect(toChangeView({ changeId: "x" })).toBeUndefined();
    expect(toEditView({ position: 0 })).toBeUndefined();
    expect(
      toEditView({ position: 2, targetKey: "k", operation: "end", endOn: "2026-12-31" }),
    ).toEqual({
      position: 2,
      targetType: "",
      targetKey: "k",
      operation: "end",
      endOn: "2026-12-31",
    });
    expect(
      changeDetailOf({ change: change(), edits: [edit(0), "junk"], next: "199" }),
    ).toMatchObject({
      edits: [{ position: 0 }],
      next: "199",
    });
    expect(changeDetailOf(null)).toEqual({ edits: [] });
  });

  it("writes values with rupees in lakh grouping", () => {
    expect(valueLine({ value: { ceilingPaisePerUnit: 12_500_050 }, unit: "vial" })).toBe(
      "value: {ceilingPaisePerUnit: ₹1,25,000.50}; unit: vial",
    );
    expect(valueLine({ keywords: ["a", "b"], rate: 0.18 })).toBe("keywords: a, b; rate: 0.18");
    expect(valueLine(undefined)).toBe("");
    expect(valueLine(true)).toBe("true");
  });

  it("names what is missing for approval and links only https sources", () => {
    const view = toChangeView(change({ why: " ", source: "", editCount: 0, proposedBy: "" }))!;
    expect(missingForApproval(view)).toEqual(["who", "what", "why", "source"]);
    expect(sourceLink("https://example.test/a")).toBe("https://example.test/a");
    expect(sourceLink("http://example.test/a")).toBeUndefined();
    expect(sourceLink("javascript:alert(1)")).toBeUndefined();
    expect(sourceLink("Gazette 2026")).toBeUndefined();
  });

  it("names the first targets and how many more", () => {
    const view = toChangeView(
      change({
        editCount: 5,
        targets: [1, 2, 3, 4].map((i) => ({ targetKey: `k${i}`, operation: "add" })),
      }),
    )!;
    expect(targetsLine(view)).toBe("add k1, add k2, add k3 (+2)");
  });
});

describe("ChangeListPage", () => {
  it("lists changes with links and states", async () => {
    const fake = fakeClient({ "GET /rules/changes": () => ready({ rows: [change()] }) });
    render(<ChangeListPage client={fake.client} />);
    expect(await screen.findByRole("link", { name: ID })).toHaveAttribute("href", PAGE);
    expect(screen.getByText("1: replace gst-rate/k0")).toBeInTheDocument();
    expect(screen.getByTestId("state-badge")).toHaveTextContent("Proposed");
  });

  it("S17: a failed read shows Try again and no rows", async () => {
    const fake = fakeClient({
      "GET /rules/changes": () =>
        refused({ status: 503, code: "STORE_UNAVAILABLE", kind: "unavailable" }),
    });
    render(<ChangeListPage client={fake.client} />);
    expect(await screen.findByTestId("load-state-failed")).toBeInTheDocument();
  });
});

describe("ChangePage", () => {
  it("S20: shows 200 edits with before → after, then Load more shows the other 150", async () => {
    const all = Array.from({ length: 350 }, (_, i) => edit(i));
    const fake = fakeClient({
      "GET /rules/changes/{changeId}": (o) => {
        const start = o.query?.after === undefined ? 0 : Number(o.query.after) + 1;
        const slice = all.slice(start, start + 200);
        const next = start + 200 < all.length ? String(start + 199) : undefined;
        return ready({
          change: change({ editCount: 350 }),
          edits: slice,
          ...(next ? { next } : {}),
        });
      },
    });
    render(
      <ChangePage
        changeId={ID}
        pagePath={PAGE}
        roles={["domain-admin"]}
        staffId={ADMIN_ID}
        client={fake.client}
      />,
    );
    expect(await screen.findByText("nppa-ceiling/k199")).toBeInTheDocument();
    expect(screen.queryByText("nppa-ceiling/k200")).toBeNull();
    const firstRow = screen.getByText("nppa-ceiling/k0").closest("tr")!;
    expect(within(firstRow).getByText(/₹1,25,000.50/)).toBeInTheDocument();
    expect(within(firstRow).getByText(/₹99.50/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(await screen.findByText("nppa-ceiling/k349")).toBeInTheDocument();
    expect(fake.callsOf("GET /rules/changes/{changeId}")[1]!.query).toEqual({
      after: "199",
      limit: 200,
    });
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("shows an add as a new item and an end with its last day", async () => {
    const fake = fakeClient({
      "GET /rules/changes/{changeId}": () =>
        ready({
          change: change({ editCount: 2 }),
          edits: [
            { ...edit(0), operation: "add", before: undefined, beforeRevision: undefined },
            {
              position: 1,
              targetType: "reference-item",
              targetKey: "gst-rate/k1",
              operation: "end",
              beforeRevision: 2,
              endOn: "2026-12-31",
            },
          ],
        }),
    });
    render(
      <ChangePage
        changeId={ID}
        pagePath={PAGE}
        roles={["domain-admin"]}
        staffId={ADMIN_ID}
        client={fake.client}
      />,
    );
    expect(await screen.findAllByText("New item")).toHaveLength(1);
    expect(screen.getByText(/Last day/)).toBeInTheDocument();
  });

  it("approves another person's change and shows the version in force", async () => {
    const fake = fakeClient({
      "GET /rules/changes/{changeId}": (_o, n) =>
        ready({ change: change(n > 1 ? { status: "approved" } : {}), edits: [edit(0)] }),
      [APPROVE_ACTION]: () => ready({ ruleLibraryVersion: "2026.12.20-1" }),
    });
    render(
      <ChangePage
        changeId={ID}
        pagePath={PAGE}
        roles={["domain-admin"]}
        staffId={ADMIN_ID}
        client={fake.client}
      />,
    );
    await screen.findByTestId("change-facts");
    expect(screen.queryByTestId("self-approval")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(await screen.findByTestId("change-approved")).toHaveTextContent(
      "Approved. Library version 2026.12.20-1 is now in force.",
    );
    expect(fake.callsOf(APPROVE_ACTION)[0]).toMatchObject({ params: { changeId: ID }, body: {} });
    expect(await screen.findByTestId("change-closed")).toHaveTextContent("Approved");
  });

  it("S7: the proposer must give a self-approval reason, kept across the step-up", async () => {
    const navigate = jest.fn();
    const fake = fakeClient({
      "GET /rules/changes/{changeId}": () => ready({ change: change(), edits: [edit(0)] }),
      [APPROVE_ACTION]: (_o, n) =>
        n === 1
          ? refused({ status: 401, code: "STEP_UP_REQUIRED", kind: "step-up" })
          : ready({ ruleLibraryVersion: "v2" }),
    });
    const { unmount } = render(
      <ChangePage
        changeId={ID}
        pagePath={PAGE}
        roles={["ops"]}
        staffId={OPS_ID}
        client={fake.client}
        navigate={navigate}
      />,
    );
    await screen.findByTestId("self-approval");
    const approve = screen.getByRole("button", { name: "Approve" });
    expect(approve).toBeDisabled();
    expect(screen.getByTestId("action-disabled-reason")).toHaveTextContent(
      "say why you are approving",
    );
    fireEvent.change(screen.getByLabelText("Why you are approving your own change"), {
      target: { value: "Synthetic: no second reviewer this week" },
    });
    fireEvent.click(approve);
    fireEvent.click(await screen.findByRole("button", { name: "Confirm it's you" }));
    expect(navigate).toHaveBeenCalledWith(stepUpAddress(PAGE));
    unmount();
    forgetTaken();
    render(
      <ChangePage
        changeId={ID}
        pagePath={PAGE}
        roles={["ops"]}
        staffId={OPS_ID}
        client={fake.client}
        navigate={navigate}
      />,
    );
    await screen.findByTestId("self-approval");
    expect(screen.getByLabelText("Why you are approving your own change")).toHaveValue(
      "Synthetic: no second reviewer this week",
    );
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(fake.callsOf(APPROVE_ACTION)).toHaveLength(2));
    expect(fake.callsOf(APPROVE_ACTION)[1]!.body).toEqual({
      selfApprovalReason: "Synthetic: no second reviewer this week",
    });
  });

  it("disables Approve naming a missing field (BR3.3)", async () => {
    const fake = fakeClient({
      "GET /rules/changes/{changeId}": () =>
        ready({ change: change({ source: "", editCount: 0 }), edits: [] }),
    });
    render(
      <ChangePage
        changeId={ID}
        pagePath={PAGE}
        roles={["domain-admin"]}
        staffId={ADMIN_ID}
        client={fake.client}
      />,
    );
    await screen.findByTestId("change-facts");
    expect(screen.getByRole("button", { name: "Approve" })).toBeDisabled();
    expect(screen.getByTestId("action-disabled-reason")).toHaveTextContent(
      "the change has no edits, source.",
    );
  });

  it("NOT_APPROVED reloads the change and shows it closed", async () => {
    const fake = fakeClient({
      "GET /rules/changes/{changeId}": (_o, n) =>
        ready({ change: change(n > 1 ? { status: "withdrawn" } : {}), edits: [edit(0)] }),
      [APPROVE_ACTION]: () => refused({ status: 409, code: "NOT_APPROVED" }),
    });
    render(
      <ChangePage
        changeId={ID}
        pagePath={PAGE}
        roles={["domain-admin"]}
        staffId={ADMIN_ID}
        client={fake.client}
      />,
    );
    await screen.findByTestId("change-facts");
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));
    expect(await screen.findByTestId("change-closed")).toHaveTextContent(
      "This change is Withdrawn",
    );
  });

  it("withdraws after a confirmation, for the proposer or ops only", async () => {
    const fake = fakeClient({
      "GET /rules/changes/{changeId}": (_o, n) =>
        ready({ change: change(n > 1 ? { status: "withdrawn" } : {}), edits: [edit(0)] }),
      "POST /rules/changes/{changeId}/withdraw": () => ready(undefined, 204),
    });
    const { unmount } = render(
      <ChangePage
        changeId={ID}
        pagePath={PAGE}
        roles={["domain-admin"]}
        staffId={ADMIN_ID}
        client={fake.client}
      />,
    );
    await screen.findByTestId("change-facts");
    expect(screen.queryByTestId("withdraw-panel")).toBeNull();
    unmount();
    const second = fakeClient({
      "GET /rules/changes/{changeId}": (_o, n) =>
        ready({ change: change(n > 1 ? { status: "withdrawn" } : {}), edits: [edit(0)] }),
      "POST /rules/changes/{changeId}/withdraw": () => ready(undefined, 204),
    });
    render(
      <ChangePage
        changeId={ID}
        pagePath={PAGE}
        roles={["ops"]}
        staffId={ADMIN_ID}
        client={second.client}
      />,
    );
    await screen.findByTestId("withdraw-panel");
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Withdraw" }));
    await waitFor(() =>
      expect(second.callsOf("POST /rules/changes/{changeId}/withdraw")).toHaveLength(1),
    );
    expect(await screen.findByTestId("change-closed")).toHaveTextContent("Withdrawn");
  });

  it("shows a withdraw refusal", async () => {
    const fake = fakeClient({
      "GET /rules/changes/{changeId}": () => ready({ change: change(), edits: [edit(0)] }),
      "POST /rules/changes/{changeId}/withdraw": () =>
        refused({ status: 409, code: "NOT_APPROVED" }),
    });
    render(
      <ChangePage
        changeId={ID}
        pagePath={PAGE}
        roles={["ops"]}
        staffId={OPS_ID}
        client={fake.client}
      />,
    );
    await screen.findByTestId("withdraw-panel");
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Withdraw" }),
    );
    expect(await screen.findByTestId("error-summary")).toHaveTextContent("already been closed");
  });

  it("links an https source and says when the change is not found", async () => {
    const fake = fakeClient({
      "GET /rules/changes/{changeId}": () => ready({ change: change(), edits: [] }),
    });
    const { unmount } = render(
      <ChangePage
        changeId={ID}
        pagePath={PAGE}
        roles={["ops"]}
        staffId={ADMIN_ID}
        client={fake.client}
      />,
    );
    expect(
      await screen.findByRole("link", { name: "https://example.test/synthetic-list" }),
    ).toHaveAttribute("rel", "noopener noreferrer");
    unmount();
    const missing = fakeClient({ "GET /rules/changes/{changeId}": () => ready({}) });
    render(
      <ChangePage
        changeId={ID}
        pagePath={PAGE}
        roles={["ops"]}
        staffId={ADMIN_ID}
        client={missing.client}
      />,
    );
    expect(await screen.findByTestId("change-missing")).toBeInTheDocument();
  });
});

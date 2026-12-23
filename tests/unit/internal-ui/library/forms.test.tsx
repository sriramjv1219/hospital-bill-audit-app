/**
 * @jest-environment jsdom
 */
// internal-ui code-generation Steps 21 and 23 (W6; CN-IU5, CN-IU6): the reference items page, the
// one-item form, the catalogue and the labelling settings. Synthetic data only.
import "@testing-library/jest-dom";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { TextEncoder } from "node:util";
import type { ReactNode } from "react";
import { CataloguePage } from "@/units/internal-ui/library/CataloguePage";
import { LabellingSettingsPage } from "@/units/internal-ui/library/LabellingSettingsPage";
import { ReferenceItemsPage, referenceShape } from "@/units/internal-ui/library/ReferenceItemsPage";
import { ADMIN_ID, fakeClient, OPS_ID, ready, refused } from "../fakeClient";

Object.assign(globalThis, { TextEncoder });
jest.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const CHANGE = "chg_BBBBBBBBBBBBBBBBBBBBBB";
const ceiling = (key: string, revision = 1, extra: Record<string, unknown> = {}) => ({
  itemType: "reference-item",
  itemKey: `nppa-ceiling/${key}`,
  revision,
  ended: false,
  value: { value: { ceilingPaisePerUnit: 12_500_050 }, unit: "vial" },
  source: "Synthetic NPPA list",
  effectiveFrom: "2026-04-01",
  owner: OPS_ID,
  reviewDate: "2027-04-01",
  ...extra,
});

const type = (label: RegExp, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("ReferenceItemsPage", () => {
  it("lists one list's items with rupees, and reads another list when chosen", async () => {
    const fake = fakeClient({
      "GET /rules/reference-items": (o) =>
        ready({ rows: o.query?.list === "nppa-ceiling" ? [ceiling("synthetic-a")] : [] }),
    });
    render(<ReferenceItemsPage roles={["domain-admin"]} staffId={ADMIN_ID} client={fake.client} />);
    expect(await screen.findByText("synthetic-a")).toBeInTheDocument();
    expect(screen.getByText("Ceiling per unit (₹): 1,25,000.50")).toBeInTheDocument();
    expect(fake.callsOf("GET /rules/reference-items")[0]!.query).toEqual({
      list: "nppa-ceiling",
      limit: 200,
    });
    fireEvent.change(screen.getByLabelText("Reference list"), { target: { value: "gst-rate" } });
    await waitFor(() =>
      expect(fake.callsOf("GET /rules/reference-items").at(-1)!.query?.list).toBe("gst-rate"),
    );
    expect(await screen.findByText("Nothing to show.")).toBeInTheDocument();
  });

  it("shows ops the list only: no edit, add or import", async () => {
    const fake = fakeClient({
      "GET /rules/reference-items": () => ready({ rows: [ceiling("synthetic-a")] }),
    });
    render(<ReferenceItemsPage roles={["ops"]} staffId={OPS_ID} client={fake.client} />);
    await screen.findByText("synthetic-a");
    expect(screen.getByTestId("items-admin-only")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Edit/ })).toBeNull();
    expect(screen.queryByTestId("csv-import")).toBeNull();
  });

  it("loads 200 more with Show more", async () => {
    const fake = fakeClient({
      "GET /rules/reference-items": (o) =>
        o.query?.after
          ? ready({ rows: [ceiling("synthetic-b")] })
          : ready({ rows: [ceiling("synthetic-a")], next: "c1" }),
    });
    render(<ReferenceItemsPage roles={["ops"]} staffId={OPS_ID} client={fake.client} />);
    await screen.findByText("synthetic-a");
    fireEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(await screen.findByText("synthetic-b")).toBeInTheDocument();
    expect(fake.callsOf("GET /rules/reference-items")[1]!.query).toMatchObject({
      after: "c1",
      limit: 200,
    });
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  it("names every required field before sending and sends nothing", async () => {
    const fake = fakeClient({ "GET /rules/reference-items": () => ready({ rows: [] }) });
    render(<ReferenceItemsPage roles={["domain-admin"]} staffId={ADMIN_ID} client={fake.client} />);
    await screen.findByText("Nothing to show.");
    fireEvent.click(screen.getByRole("button", { name: "Add an item" }));
    fireEvent.click(screen.getByRole("button", { name: "Propose the change" }));
    const form = screen.getByTestId("one-item-form");
    expect(within(form).getByText("Item key is required.")).toBeInTheDocument();
    expect(within(form).getByText("Ceiling per unit (₹) is required.")).toBeInTheDocument();
    expect(within(form).getByText("Unit is required.")).toBeInTheDocument();
    expect(within(form).getByText("Why this change is needed is required.")).toBeInTheDocument();
    expect(fake.callsOf("POST /rules/reference-items")).toHaveLength(0);
  });

  it("proposes an edit in rupees and DD/MM/YYYY, sending paise and ISO dates", async () => {
    const fake = fakeClient({
      "GET /rules/reference-items": () => ready({ rows: [ceiling("synthetic-a", 4)] }),
      "POST /rules/reference-items": () =>
        ready({ changeId: CHANGE, warnings: [{ checkId: "chk_x" }] }, 202),
    });
    render(<ReferenceItemsPage roles={["domain-admin"]} staffId={ADMIN_ID} client={fake.client} />);
    await screen.findByText("synthetic-a");
    fireEvent.click(screen.getByRole("button", { name: "Edit synthetic-a" }));
    expect(screen.getByLabelText(/Ceiling per unit/)).toHaveValue("1,25,000.50");
    expect(screen.getByLabelText(/^Effective from/)).toHaveValue("01/04/2026");
    type(/Ceiling per unit/, "99.5");
    type(/^Why this change/, "Synthetic yearly change");
    type(/^Where this change comes from/, "Synthetic NPPA list 2027");
    fireEvent.click(screen.getByRole("button", { name: "Propose the change" }));
    await waitFor(() => expect(fake.callsOf("POST /rules/reference-items")).toHaveLength(1));
    expect(fake.callsOf("POST /rules/reference-items")[0]!.body).toEqual({
      edits: [
        {
          targetType: "reference-item",
          targetKey: "nppa-ceiling/synthetic-a",
          operation: "replace",
          beforeRevision: 4,
          after: {
            value: { ceilingPaisePerUnit: 9950 },
            unit: "vial",
            source: "Synthetic NPPA list",
            effectiveFrom: "2026-04-01",
            owner: OPS_ID,
            reviewDate: "2027-04-01",
          },
        },
      ],
      why: "Synthetic yearly change",
      source: "Synthetic NPPA list 2027",
    });
    expect(await screen.findByTestId("proposed")).toHaveTextContent("keeps 1 live check");
    expect(screen.getByRole("link", { name: "Open the change" })).toHaveAttribute(
      "href",
      `/internal/rules/changes/${CHANGE}`,
    );
  });

  it("refuses a review date before the effective date and an end shows only the end date", async () => {
    const fake = fakeClient({
      "GET /rules/reference-items": () => ready({ rows: [ceiling("synthetic-a")] }),
    });
    render(<ReferenceItemsPage roles={["domain-admin"]} staffId={ADMIN_ID} client={fake.client} />);
    await screen.findByText("synthetic-a");
    fireEvent.click(screen.getByRole("button", { name: "Edit synthetic-a" }));
    type(/^Review date/, "01/01/2026");
    fireEvent.click(screen.getByRole("button", { name: "Propose the change" }));
    expect(
      screen.getByText("The review date can't be before the effective date."),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("radio", { name: "End" }));
    expect(screen.queryByLabelText(/Ceiling per unit/)).toBeNull();
    expect(screen.getByLabelText(/^Last day/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close the form" }));
    expect(screen.queryByTestId("one-item-form")).toBeNull();
  });

  it("marks the inputs the API's problems name", async () => {
    const fake = fakeClient({
      "GET /rules/reference-items": () => ready({ rows: [] }),
      "POST /rules/reference-items": () =>
        refused({ problems: [{ position: 0, field: "entry.owner", reason: "unknown staff" }] }),
    });
    render(
      <ReferenceItemsPage
        roles={["domain-admin"]}
        staffId={ADMIN_ID}
        client={fake.client}
        initialList="gst-rate"
      />,
    );
    await screen.findByText("Nothing to show.");
    fireEvent.click(screen.getByRole("button", { name: "Add an item" }));
    type(/^Item key/, "synthetic-gst");
    type(/^Rate/, "0.18");
    type(/^Source/, "Synthetic GST note");
    type(/^Effective from/, "01/04/2026");
    type(/^Review date/, "01/04/2027");
    type(/^Why this change/, "w");
    type(/^Where this change comes from/, "s");
    fireEvent.click(screen.getByRole("button", { name: "Propose the change" }));
    expect(await screen.findByText("Owner is not accepted.")).toBeInTheDocument();
    expect(screen.queryByText(/unknown staff/)).toBeNull();
  });

  it("types an analysis setting's value by its key", () => {
    expect(referenceShape("analysis-setting").fields).toEqual([
      { name: "value", kind: "text", optional: false },
    ]);
    expect(referenceShape("nppa-ceiling")).toMatchObject({ withUnit: true, flat: false });
  });

  it("shows the session-ended line when proposing finds the session over", async () => {
    const fake = fakeClient({
      "GET /rules/reference-items": () => ready({ rows: [ceiling("synthetic-a")] }),
      "POST /rules/reference-items": () =>
        refused({ status: 401, code: "NOT_SIGNED_IN", kind: "session-ended" }),
    });
    render(<ReferenceItemsPage roles={["domain-admin"]} staffId={ADMIN_ID} client={fake.client} />);
    await screen.findByText("synthetic-a");
    fireEvent.click(screen.getByRole("button", { name: "Edit synthetic-a" }));
    type(/^Why this change/, "w");
    type(/^Where this change comes from/, "s");
    fireEvent.click(screen.getByRole("button", { name: "Propose the change" }));
    expect(await screen.findByTestId("session-ended")).toBeInTheDocument();
  });
});

describe("CataloguePage", () => {
  const entry = {
    itemType: "catalogue-entry",
    itemKey: "cat-synthetic-1",
    revision: 2,
    ended: false,
    value: {
      kind: "drug",
      standardName: "Synthetic Paracetamol",
      category: "Pharmacy (drugs)",
      synonyms: ["Synth PCM"],
      hospitalCodes: [],
    },
    source: "s",
    effectiveFrom: "2026-01-01",
    owner: ADMIN_ID,
    reviewDate: "2027-01-01",
  };

  it("lists entries and proposes an edit with a flat after", async () => {
    const fake = fakeClient({
      "GET /rules/catalogue-entries": () => ready({ rows: [entry] }),
      "POST /rules/catalogue-entries": () => ready({ changeId: CHANGE }, 202),
    });
    render(<CataloguePage staffId={ADMIN_ID} client={fake.client} />);
    expect(await screen.findByText("cat-synthetic-1")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Edit cat-synthetic-1" }));
    expect(screen.getByLabelText(/^Synonyms/)).toHaveValue("Synth PCM");
    type(/^Why this change/, "w");
    type(/^Where this change comes from/, "s");
    fireEvent.click(screen.getByRole("button", { name: "Propose the change" }));
    await waitFor(() => expect(fake.callsOf("POST /rules/catalogue-entries")).toHaveLength(1));
    const body = fake.callsOf("POST /rules/catalogue-entries")[0]!.body as {
      edits: { after: Record<string, unknown>; targetKey: string }[];
    };
    expect(body.edits[0]!.targetKey).toBe("cat-synthetic-1");
    expect(body.edits[0]!.after).toMatchObject({
      standardName: "Synthetic Paracetamol",
      synonyms: ["Synth PCM"],
      owner: ADMIN_ID,
    });
    expect(body.edits[0]!.after).not.toHaveProperty("value");
  });

  it("opens an empty add form", async () => {
    const fake = fakeClient({ "GET /rules/catalogue-entries": () => ready({ rows: [] }) });
    render(<CataloguePage staffId={ADMIN_ID} client={fake.client} />);
    await screen.findByText("Nothing to show.");
    fireEvent.click(screen.getByRole("button", { name: "Add an item" }));
    expect(screen.getByLabelText(/^Item key/)).toHaveValue("");
    expect(screen.getByLabelText(/^Owner/)).toHaveValue(ADMIN_ID);
  });
});

describe("LabellingSettingsPage", () => {
  const settings = {
    itemType: "labelling-settings",
    itemKey: "settings",
    revision: 3,
    ended: false,
    value: {
      complexCategories: ["Implants & Devices"],
      medicalNecessityIsComplex: true,
      complexValueThreshold: 5_000_000,
    },
    source: "s",
    effectiveFrom: "2026-01-01",
    owner: ADMIN_ID,
    reviewDate: "2027-01-01",
  };

  it("shows the settings in force with rupees and offers replace only", async () => {
    const fake = fakeClient({
      "GET /rules/labelling-settings": () => ready(settings),
      "PUT /rules/labelling-settings": () => ready({ changeId: CHANGE }, 202),
    });
    render(<LabellingSettingsPage staffId={ADMIN_ID} client={fake.client} />);
    const facts = await screen.findByTestId("labelling-facts");
    expect(facts).toHaveTextContent("50,000.00");
    fireEvent.click(screen.getByRole("button", { name: "Change the settings" }));
    expect(screen.queryByRole("radio")).toBeNull();
    type(/^Why this change/, "w");
    type(/^Where this change comes from/, "s");
    fireEvent.click(screen.getByRole("button", { name: "Propose the change" }));
    await waitFor(() => expect(fake.callsOf("PUT /rules/labelling-settings")).toHaveLength(1));
    const body = fake.callsOf("PUT /rules/labelling-settings")[0]!.body as {
      edits: Record<string, unknown>[];
    };
    expect(body.edits[0]).toMatchObject({
      targetKey: "settings",
      operation: "replace",
      beforeRevision: 3,
    });
  });

  it("says when no settings are set yet, and adds them", async () => {
    const fake = fakeClient({
      "GET /rules/labelling-settings": () => refused({ status: 404, code: "NOT_FOUND" }),
    });
    render(<LabellingSettingsPage staffId={ADMIN_ID} client={fake.client} />);
    expect(await screen.findByTestId("labelling-not-set")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Change the settings" }));
    expect(screen.getByTestId("one-item-form")).toBeInTheDocument();
  });

  it("shows a failure with Try again, and the session-ended line", async () => {
    const down = fakeClient({
      "GET /rules/labelling-settings": (_o, n) =>
        n === 1
          ? refused({ status: 503, code: "STORE_UNAVAILABLE", kind: "unavailable" })
          : ready(settings),
    });
    const { unmount } = render(<LabellingSettingsPage staffId={ADMIN_ID} client={down.client} />);
    expect(await screen.findByTestId("load-state-failed")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByTestId("labelling-facts")).toBeInTheDocument();
    unmount();
    const ended = fakeClient({
      "GET /rules/labelling-settings": () =>
        refused({ status: 401, code: "NOT_SIGNED_IN", kind: "session-ended" }),
    });
    render(<LabellingSettingsPage staffId={ADMIN_ID} client={ended.client} />);
    expect(await screen.findByTestId("session-ended")).toBeInTheDocument();
  });
});

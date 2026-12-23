/**
 * @jest-environment jsdom
 */
// internal-ui code-generation Step 44 (W20, W21, W22; BR1.5, BR2.2; rules-access BR9.4 to BR9.7):
// staff accounts with step-ups that keep nothing, anonymise behind a confirmation, the last-ops
// refusal; the access log with no search; the residency decision. Synthetic accounts only.
import "@testing-library/jest-dom";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import {
  accountRowsOf,
  addAccountBody,
  checkAddAccount,
  EMPTY_ACCOUNT,
  rolesText,
  toggleRole,
} from "@/units/internal-ui/admin/accounts";
import {
  ACCOUNTS_PATH,
  AccountsPage,
  ANONYMISE_ACTION,
  changeRefusalText,
  DEACTIVATE_ACTION,
  ROLES_ACTION,
} from "@/units/internal-ui/admin/AccountsPage";
import { AccessLogPage, logRowsOf } from "@/units/internal-ui/admin/AccessLogPage";
import {
  checkDecision,
  decisionOf,
  EMPTY_DECISION,
  istToday,
  RESIDENCY_PATH,
  ResidencyPage,
} from "@/units/internal-ui/admin/ResidencyPage";
import { forgetTaken, stepUpAddress } from "@/units/internal-ui/stepup/useStepUp";
import { t } from "@/text/catalogue";
import { ADMIN_ID, fakeClient, OPS_ID, ready, refused, type Handler } from "../fakeClient";

const OTHER_ID = "stf_SyntheticFormerStaff03";
const ACCOUNTS = {
  rows: [
    {
      accountId: OPS_ID,
      displayName: "Synthetic Ops",
      roles: ["ops"],
      active: true,
      createdAt: "2026-11-01T05:30:00.000Z",
      subject: "must-not-show",
    },
    {
      accountId: ADMIN_ID,
      displayName: "Synthetic Admin",
      roles: ["ops", "domain-admin"],
      active: true,
      createdAt: "2026-11-01T05:30:00.000Z",
    },
    {
      accountId: OTHER_ID,
      displayName: "Synthetic Former",
      roles: ["support"],
      active: false,
      createdAt: "2026-11-01T05:30:00.000Z",
      deactivatedAt: "2026-12-01T05:30:00.000Z",
    },
  ],
};
const stepUp = () => refused({ status: 401, code: "STEP_UP_REQUIRED", kind: "step-up" });

beforeEach(() => {
  window.sessionStorage.clear();
  forgetTaken();
});

describe("account data", () => {
  it("reads rows without subject or issuer and skips a row with a bad ID", () => {
    const rows = accountRowsOf({ rows: [...ACCOUNTS.rows, { accountId: "x" }] });
    expect(rows).toHaveLength(3);
    expect(JSON.stringify(rows)).not.toContain("must-not-show");
    expect(rows[2]).toEqual(expect.objectContaining({ active: false, anonymised: false }));
    expect(accountRowsOf(undefined)).toEqual([]);
  });

  it("checks the add form against the API's limits", () => {
    expect(Object.keys(checkAddAccount(EMPTY_ACCOUNT)).sort()).toEqual(
      ["displayName", "issuer", "roles", "subject"].sort(),
    );
    const long = {
      displayName: "x".repeat(101),
      issuer: "i".repeat(257),
      subject: "s",
      roles: ["ops"] as const,
    };
    expect(checkAddAccount({ ...long, roles: [...long.roles] })).toEqual({
      displayName: "This is longer than 100 characters.",
      issuer: "This is longer than 256 characters.",
    });
    expect(
      addAccountBody({
        displayName: " A ",
        issuer: " i ",
        subject: " s ",
        roles: ["support", "ops"],
      }),
    ).toEqual({ displayName: "A", issuer: "i", subject: "s", roles: ["ops", "support"] });
  });

  it("toggles roles and names them in words", () => {
    expect(toggleRole(["ops"], "support")).toEqual(["ops", "support"]);
    expect(toggleRole(["ops", "support"], "ops")).toEqual(["support"]);
    expect(rolesText(["ops", "domain-admin"])).toBe("Ops, Domain admin");
  });

  it("words the VALIDATION_FAILED refusals of each change", () => {
    const failed = refused({ code: "VALIDATION_FAILED" });
    expect(changeRefusalText(ROLES_ACTION)(failed)).toBe(
      "At least one active ops account must remain.",
    );
    expect(changeRefusalText(DEACTIVATE_ACTION)(failed)).toBe(t("internal.accounts.last-ops"));
    expect(changeRefusalText(ANONYMISE_ACTION)(failed)).toBe(
      t("internal.accounts.anonymise-needs"),
    );
    expect(changeRefusalText(ROLES_ACTION)(refused({ code: "NOT_FOUND" }))).toBeUndefined();
    expect(
      changeRefusalText(ROLES_ACTION)(
        refused({ code: "VALIDATION_FAILED", problems: [{ field: "x" }] }),
      ),
    ).toBeUndefined();
  });
});

describe("AccountsPage", () => {
  const load = (extra: Record<string, Handler> = {}) =>
    fakeClient({ "GET /accounts": () => ready(ACCOUNTS), ...extra });

  it("lists the accounts with roles and state, never the subject or issuer", async () => {
    const fake = load();
    render(<AccountsPage client={fake.client} />);
    const table = await screen.findByRole("table", { name: t("internal.accounts.caption") });
    expect(
      within(table).getByRole("rowheader", { name: "Synthetic Admin" }).closest("tr"),
    ).toHaveTextContent("Ops, Domain admin");
    expect(
      within(table).getByRole("rowheader", { name: "Synthetic Former" }).closest("tr"),
    ).toHaveTextContent("Deactivated");
    expect(document.body).not.toHaveTextContent("must-not-show");
    expect(fake.callsOf("GET /accounts")[0]!.query).toEqual({ limit: 200 });
  });

  it("adds an account after the browser checks and reloads the list", async () => {
    const fake = load({ "POST /accounts": () => ready({ accountId: OTHER_ID }, 201) });
    render(<AccountsPage client={fake.client} />);
    await screen.findByRole("table");
    const add = screen.getByRole("button", { name: t("internal.accounts.add") });
    fireEvent.click(add);
    expect(screen.getByText(t("internal.accounts.need-name"))).toBeInTheDocument();
    expect(fake.callsOf("POST /accounts")).toHaveLength(0);
    fireEvent.change(screen.getByTestId("account-name"), { target: { value: "Synthetic New" } });
    fireEvent.change(screen.getByTestId("account-issuer"), {
      target: { value: "https://idp.example.test" },
    });
    fireEvent.change(screen.getByTestId("account-subject"), { target: { value: "synthetic-new" } });
    fireEvent.click(within(screen.getByTestId("account-add-roles")).getByLabelText("Support"));
    fireEvent.click(add);
    expect(await screen.findByText(t("internal.accounts.added"))).toBeInTheDocument();
    expect(fake.callsOf("POST /accounts")[0]!.body).toEqual({
      displayName: "Synthetic New",
      issuer: "https://idp.example.test",
      subject: "synthetic-new",
      roles: ["support"],
    });
    await waitFor(() => expect(fake.callsOf("GET /accounts").length).toBeGreaterThan(1));
  });

  it("asks for a step-up on adding and keeps no field across it", async () => {
    const navigate = jest.fn();
    const fake = load({ "POST /accounts": stepUp });
    const { unmount } = render(<AccountsPage client={fake.client} navigate={navigate} />);
    await screen.findByRole("table");
    fireEvent.change(screen.getByTestId("account-name"), { target: { value: "Synthetic New" } });
    fireEvent.change(screen.getByTestId("account-issuer"), { target: { value: "iss" } });
    fireEvent.change(screen.getByTestId("account-subject"), { target: { value: "sub" } });
    fireEvent.click(within(screen.getByTestId("account-add-roles")).getByLabelText("Ops"));
    fireEvent.click(screen.getByRole("button", { name: t("internal.accounts.add") }));
    fireEvent.click(await screen.findByRole("button", { name: t("internal.step-up.button") }));
    expect(navigate).toHaveBeenCalledWith(stepUpAddress(ACCOUNTS_PATH));
    const kept = window.sessionStorage.getItem(`hbc-stepup:${ACCOUNTS_PATH}`) ?? "";
    expect(kept).not.toContain("Synthetic New");
    expect(JSON.parse(kept).fields).toEqual({});
    unmount();
    forgetTaken();
    render(<AccountsPage client={fake.client} navigate={navigate} />);
    expect(await screen.findByText(t("internal.accounts.type-again"))).toBeInTheDocument();
    expect(screen.getByTestId("account-name")).toHaveValue("");
  });

  it("sets roles for a chosen account and shows the last-ops refusal", async () => {
    const fake = load({
      "PUT /accounts/roles": (_o, n) =>
        n === 1 ? refused({ code: "VALIDATION_FAILED" }) : ready(undefined, 204),
    });
    render(<AccountsPage client={fake.client} />);
    await screen.findByRole("table");
    const set = screen.getByRole("button", { name: t("internal.accounts.set-roles") });
    expect(set).toBeDisabled();
    fireEvent.change(screen.getByTestId("account-pick"), { target: { value: OPS_ID } });
    expect(screen.getByTestId("account-chosen")).toHaveTextContent("Roles: Ops. Active.");
    const choices = within(screen.getByTestId("account-change-roles"));
    fireEvent.click(choices.getByLabelText("Ops"));
    expect(set).toBeDisabled();
    fireEvent.click(choices.getByLabelText("Support"));
    fireEvent.click(set);
    expect(await screen.findByText(t("internal.accounts.last-ops"))).toBeInTheDocument();
    fireEvent.click(set);
    expect(await screen.findByText(t("internal.accounts.roles-set"))).toBeInTheDocument();
    expect(fake.callsOf("PUT /accounts/roles")[1]!.body).toEqual({
      accountId: OPS_ID,
      roles: ["support"],
    });
  });

  it("deactivates an active account and activates a deactivated one", async () => {
    const fake = load({
      "POST /accounts/deactivate": () => ready(undefined, 204),
      "POST /accounts/activate": () => ready(undefined, 204),
    });
    render(<AccountsPage client={fake.client} />);
    await screen.findByRole("table");
    const pick = screen.getByTestId("account-pick");
    fireEvent.change(pick, { target: { value: ADMIN_ID } });
    expect(screen.getByRole("button", { name: t("internal.accounts.activate") })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: t("internal.accounts.deactivate") }));
    expect(await screen.findByText(t("internal.accounts.deactivated"))).toBeInTheDocument();
    expect(fake.callsOf("POST /accounts/deactivate")[0]!.body).toEqual({ accountId: ADMIN_ID });
    fireEvent.change(pick, { target: { value: OTHER_ID } });
    expect(screen.getByRole("button", { name: t("internal.accounts.deactivate") })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: t("internal.accounts.activate") }));
    expect(await screen.findByText(t("internal.accounts.activated"))).toBeInTheDocument();
  });

  it("anonymises only after the confirmation, naming former-<staffId>", async () => {
    const fake = load({ "POST /accounts/anonymise": () => ready(undefined, 204) });
    render(<AccountsPage client={fake.client} />);
    await screen.findByRole("table");
    const anonymise = screen.getByRole("button", { name: t("internal.accounts.anonymise") });
    fireEvent.change(screen.getByTestId("account-pick"), { target: { value: OPS_ID } });
    expect(anonymise).toBeDisabled();
    expect(screen.getByText(t("internal.accounts.deactivate-first"))).toBeInTheDocument();
    fireEvent.change(screen.getByTestId("account-pick"), { target: { value: OTHER_ID } });
    fireEvent.click(anonymise);
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent(`former-${OTHER_ID}`);
    expect(fake.callsOf("POST /accounts/anonymise")).toHaveLength(0);
    fireEvent.click(
      within(dialog).getByRole("button", { name: t("internal.accounts.anonymise-confirm") }),
    );
    expect(await screen.findByTestId("action-notice")).toHaveTextContent(
      t("internal.redact.confirmed"),
    );
    fireEvent.click(anonymise);
    expect(await screen.findByText(t("internal.accounts.anonymised"))).toBeInTheDocument();
    expect(fake.callsOf("POST /accounts/anonymise")[0]!.body).toEqual({ accountId: OTHER_ID });
  });

  it("asks for a step-up on a change and keeps nothing, so the account is chosen again", async () => {
    const navigate = jest.fn();
    const fake = load({ "POST /accounts/deactivate": stepUp });
    const { unmount } = render(<AccountsPage client={fake.client} navigate={navigate} />);
    await screen.findByRole("table");
    fireEvent.change(screen.getByTestId("account-pick"), { target: { value: ADMIN_ID } });
    fireEvent.click(screen.getByRole("button", { name: t("internal.accounts.deactivate") }));
    fireEvent.click(await screen.findByRole("button", { name: t("internal.step-up.button") }));
    expect(navigate).toHaveBeenCalledWith(stepUpAddress(ACCOUNTS_PATH));
    unmount();
    forgetTaken();
    render(<AccountsPage client={fake.client} navigate={navigate} />);
    await screen.findByRole("table");
    expect(screen.getByText(t("internal.accounts.choose-again"))).toBeInTheDocument();
    expect(screen.getByTestId("account-pick")).toHaveValue("");
  });
});

describe("AccessLogPage", () => {
  const entry = (n: number, extra = {}) => ({
    accessLogId: `alg_SyntheticEntry${String(n).padStart(8, "0")}`,
    at: `2026-12-0${n}T05:30:00.000Z`,
    staffId: OPS_ID,
    action: "read",
    targetType: "test-bill",
    targetId: "tbl_SyntheticBillAAAAAAAAA",
    outcome: "allowed",
    channel: "web",
    ...extra,
  });

  it("reads entries in the API's order and drops a malformed one", () => {
    const rows = logRowsOf({ rows: [entry(2), entry(1), { accessLogId: "x" }] });
    expect(rows.map((r) => r.at)).toEqual(["2026-12-02T05:30:00.000Z", "2026-12-01T05:30:00.000Z"]);
    expect(logRowsOf(null)).toEqual([]);
  });

  it("lists the entries with no search box, and shows more by cursor", async () => {
    const fake = fakeClient({
      "GET /access-log": (o) =>
        o.query?.after
          ? ready({ rows: [entry(1, { staffId: undefined, targetId: undefined })] })
          : ready({
              rows: [entry(3, { action: "account-deactivated", marker: "anonymised" })],
              next: "cursor-1",
            }),
    });
    render(<AccessLogPage client={fake.client} />);
    const table = await screen.findByRole("table", { name: t("internal.log.caption") });
    expect(table).toHaveTextContent("account-deactivated (anonymised)");
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: t("internal.table.more") }));
    await waitFor(() => expect(within(table).getAllByRole("row")).toHaveLength(3));
    expect(fake.callsOf("GET /access-log")[1]!.query).toEqual({ limit: 200, after: "cursor-1" });
    expect(table).toHaveTextContent("—");
  });

  it("shows the role refusal for a role that may not read the log", async () => {
    const fake = fakeClient({
      "GET /access-log": () => refused({ status: 403, code: "ROLE_DENIED" }),
    });
    render(<AccessLogPage client={fake.client} />);
    expect(await screen.findByText(t("internal.role-denied"))).toBeInTheDocument();
  });
});

describe("ResidencyPage", () => {
  const TODAY = Date.parse("2026-12-23T00:00:00.000Z");

  it("checks the date and both texts", () => {
    expect(checkDecision(EMPTY_DECISION, "2026-12-23")).toEqual({
      decidedOn: t("internal.residency.need-date"),
      summary: t("internal.residency.need-text"),
      whereRecorded: t("internal.residency.need-text"),
    });
    expect(
      checkDecision(
        { decidedOn: "2026-12-24", summary: "x".repeat(501), whereRecorded: "Founder's folder" },
        "2026-12-23",
      ),
    ).toEqual({
      decidedOn: t("internal.residency.future"),
      summary: "This is longer than 500 characters.",
    });
    expect(istToday(Date.parse("2026-12-23T20:00:00.000Z"))).toBe("2026-12-24");
    expect(decisionOf({ inForce: false })).toBeUndefined();
  });

  it("shows that no decision is in force and records one after the checks", async () => {
    const fake = fakeClient({
      "GET /residency-decision": (_o, n) =>
        n === 1
          ? ready({ inForce: false })
          : ready({
              inForce: true,
              decidedOn: "2026-12-20",
              summary: "Synthetic decision text",
              whereRecorded: "Synthetic folder",
              recordedAt: "2026-12-23T05:30:00.000Z",
            }),
      "POST /residency-decision": () => ready({ decisionId: "x" }, 201),
    });
    render(<ResidencyPage client={fake.client} now={() => TODAY} />);
    expect(await screen.findByTestId("residency-none")).toBeInTheDocument();
    const record = screen.getByRole("button", { name: t("internal.residency.record") });
    fireEvent.click(record);
    expect(screen.getByText(t("internal.residency.need-date"))).toBeInTheDocument();
    expect(fake.callsOf("POST /residency-decision")).toHaveLength(0);
    fireEvent.change(screen.getByTestId("residency-date"), { target: { value: "2026-12-20" } });
    fireEvent.change(screen.getByTestId("residency-summary"), {
      target: { value: " Synthetic decision text " },
    });
    fireEvent.change(screen.getByTestId("residency-where"), {
      target: { value: "Synthetic folder" },
    });
    fireEvent.click(record);
    expect(await screen.findByTestId("residency-in-force")).toHaveTextContent(
      "Synthetic decision text",
    );
    expect(fake.callsOf("POST /residency-decision")[0]!.body).toEqual({
      decidedOn: "2026-12-20",
      summary: "Synthetic decision text",
      whereRecorded: "Synthetic folder",
    });
  });

  it("asks for a step-up, keeps nothing, and reads the decision again on ALREADY_IN_FORCE", async () => {
    const navigate = jest.fn();
    const fake = fakeClient({
      "GET /residency-decision": () => ready({ inForce: false }),
      "POST /residency-decision": (_o, n) =>
        n === 1 ? stepUp() : refused({ status: 409, code: "ALREADY_IN_FORCE" }),
    });
    render(<ResidencyPage client={fake.client} navigate={navigate} now={() => TODAY} />);
    await screen.findByTestId("residency-none");
    fireEvent.change(screen.getByTestId("residency-date"), { target: { value: "2026-12-20" } });
    fireEvent.change(screen.getByTestId("residency-summary"), { target: { value: "Synthetic" } });
    fireEvent.change(screen.getByTestId("residency-where"), { target: { value: "Synthetic" } });
    fireEvent.click(screen.getByRole("button", { name: t("internal.residency.record") }));
    fireEvent.click(await screen.findByRole("button", { name: t("internal.step-up.button") }));
    expect(navigate).toHaveBeenCalledWith(stepUpAddress(RESIDENCY_PATH));
    expect(
      JSON.parse(window.sessionStorage.getItem(`hbc-stepup:${RESIDENCY_PATH}`)!).fields,
    ).toEqual({});
    fireEvent.click(screen.getByRole("button", { name: t("internal.residency.record") }));
    expect(
      await screen.findByText("A residency decision is already in force."),
    ).toBeInTheDocument();
    await waitFor(() => expect(fake.callsOf("GET /residency-decision").length).toBe(2));
  });
});

/**
 * @jest-environment jsdom
 */
// internal-ui code-generation Step 20 (W5; S1, S2; BR3.1, BR3.2): the check list and the check page,
// the switch with its step-up round trip, and the admin view. Synthetic data only.
import "@testing-library/jest-dom";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { CheckListPage } from "@/units/internal-ui/rules/CheckListPage";
import { CheckPage, promoteAddress, SWITCH_ACTION } from "@/units/internal-ui/rules/CheckPage";
import {
  checkCode,
  checkRowsOf,
  classText,
  stateWord,
  toCheckRow,
} from "@/units/internal-ui/rules/checks";
import { keepForStepUp } from "@/units/internal-ui/stepup/stepUpStore";
import { forgetTaken, stepUpAddress } from "@/units/internal-ui/stepup/useStepUp";
import { fakeClient, OPS_ID, ready, refused } from "../fakeClient";

jest.mock("next/link", () => ({
  __esModule: true,
  default: ({
    href,
    children,
    prefetch,
  }: {
    href: string;
    children: ReactNode;
    prefetch?: boolean;
  }) => (
    <a href={href} data-prefetch={String(prefetch)}>
      {children}
    </a>
  ),
}));

const PAGE = "/internal/rules/checks/chk_los-01";
const check = (over: Record<string, unknown> = {}, value: Record<string, unknown> = {}) => ({
  itemType: "check",
  itemKey: "chk_los-01",
  revision: 2,
  ended: false,
  effectiveFrom: "2026-11-01",
  reviewDate: "2027-11-01",
  source: "Synthetic declaration",
  owner: OPS_ID,
  libraryVersion: "2026.11.07-1",
  checkClass: "likely-error",
  value: { name: "Room days vs stay", family: "los", state: "shadow", thresholds: {}, ...value },
  ...over,
});

beforeEach(() => {
  window.sessionStorage.clear();
  forgetTaken();
});

describe("check rows", () => {
  it("reads check rows, skipping ended and malformed ones", () => {
    expect(toCheckRow(check())).toMatchObject({
      checkId: "chk_los-01",
      code: "LOS-01",
      state: "shadow",
      checkClass: "likely-error",
    });
    expect(toCheckRow({ itemKey: "not-a-check" })).toBeUndefined();
    expect(toCheckRow(null)).toBeUndefined();
    expect(
      checkRowsOf({ rows: [check(), check({ itemKey: "chk_old-01", ended: true })] }),
    ).toHaveLength(1);
    expect(checkRowsOf({})).toEqual([]);
    expect(toCheckRow(check({ checkClass: undefined }))!.checkClass).toBe("no-class");
  });

  it("names codes, classes and states in words", () => {
    expect(checkCode("chk_los-01")).toBe("LOS-01");
    expect(checkCode("other")).toBe("other");
    expect(classText("worth-asking")).toBe("Worth asking");
    expect(classText("unknown")).toBe("unknown");
    expect(stateWord("shadow")).toBe("shadow");
    expect(stateWord("new-state")).toBe("new-state");
    expect(promoteAddress("chk_los-01")).toBe("/internal/quality/promote/chk_los-01");
  });
});

describe("CheckListPage", () => {
  it("lists checks with links to their pages", async () => {
    const fake = fakeClient({ "GET /rules/checks": () => ready({ rows: [check()] }) });
    render(<CheckListPage client={fake.client} />);
    const link = await screen.findByRole("link", { name: "LOS-01" });
    expect(link).toHaveAttribute("href", PAGE);
    expect(screen.getByText("Room days vs stay")).toBeInTheDocument();
    expect(screen.getByText("Likely error")).toBeInTheDocument();
  });

  it("S17: shows the failure with Try again", async () => {
    const fake = fakeClient({
      "GET /rules/checks": () =>
        refused({ status: 503, code: "STORE_UNAVAILABLE", kind: "unavailable" }),
    });
    render(<CheckListPage client={fake.client} />);
    expect(await screen.findByTestId("load-state-failed")).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "LOS-01" })).toBeNull();
  });
});

describe("CheckPage", () => {
  it("S1: a domain admin sees the facts and no switch", async () => {
    const fake = fakeClient({ "GET /rules/checks": () => ready({ rows: [check()] }) });
    render(
      <CheckPage
        checkId="chk_los-01"
        pagePath={PAGE}
        roles={["domain-admin"]}
        client={fake.client}
      />,
    );
    expect(await screen.findByTestId("check-facts")).toHaveTextContent("Room days vs stay");
    expect(screen.getByTestId("check-admin-view")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Switch now" })).toBeNull();
    expect(screen.getByRole("link", { name: "Make live through promotion" })).toHaveAttribute(
      "data-prefetch",
      "false",
    );
  });

  it("says when the check is not in the library", async () => {
    const fake = fakeClient({ "GET /rules/checks": () => ready({ rows: [] }) });
    render(<CheckPage checkId="chk_los-01" pagePath={PAGE} roles={["ops"]} client={fake.client} />);
    expect(await screen.findByTestId("check-missing")).toBeInTheDocument();
  });

  it("disables the switch with its reason in text until a state and reason are given", async () => {
    const fake = fakeClient({ "GET /rules/checks": () => ready({ rows: [check()] }) });
    render(<CheckPage checkId="chk_los-01" pagePath={PAGE} roles={["ops"]} client={fake.client} />);
    await screen.findByTestId("check-facts");
    const button = screen.getByRole("button", { name: "Switch now" });
    expect(button).toBeDisabled();
    expect(screen.getByTestId("action-disabled-reason")).toHaveTextContent(
      "Choose Shadow or Off first.",
    );
    fireEvent.click(screen.getByRole("radio", { name: "Shadow" }));
    expect(screen.getByTestId("action-disabled-reason")).toHaveTextContent("Give a reason");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Synthetic reason" } });
    expect(screen.getByTestId("action-disabled-reason")).toHaveTextContent("already in that state");
    fireEvent.click(screen.getByRole("radio", { name: "Off" }));
    expect(button).toBeEnabled();
  });

  it("S2: a step-up keeps the state and reason, and the switch then succeeds", async () => {
    const navigate = jest.fn();
    let state = "shadow";
    const fake = fakeClient({
      "GET /rules/checks": () => ready({ rows: [check({}, { state })] }),
      [SWITCH_ACTION]: (_o, n) => {
        if (n === 1) return refused({ status: 401, code: "STEP_UP_REQUIRED", kind: "step-up" });
        state = "off";
        return ready({ ruleLibraryVersion: "2026.11.07-2" });
      },
    });
    const { unmount } = render(
      <CheckPage
        checkId="chk_los-01"
        pagePath={PAGE}
        roles={["ops"]}
        client={fake.client}
        navigate={navigate}
      />,
    );
    await screen.findByTestId("check-facts");
    fireEvent.click(screen.getByRole("radio", { name: "Off" }));
    fireEvent.change(screen.getByRole("textbox"), {
      target: { value: "Synthetic false positives" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Switch now" }));
    fireEvent.click(await screen.findByRole("button", { name: "Confirm it's you" }));
    expect(navigate).toHaveBeenCalledWith(stepUpAddress(PAGE));
    unmount();
    // Back from the provider: a new page load.
    forgetTaken();
    render(
      <CheckPage
        checkId="chk_los-01"
        pagePath={PAGE}
        roles={["ops"]}
        client={fake.client}
        navigate={navigate}
      />,
    );
    await screen.findByTestId("check-facts");
    expect(screen.getByRole("radio", { name: "Off" })).toBeChecked();
    expect(screen.getByRole("textbox")).toHaveValue("Synthetic false positives");
    expect(screen.getByTestId("action-notice")).toHaveTextContent("Confirmed.");
    fireEvent.click(screen.getByRole("button", { name: "Switch now" }));
    expect(await screen.findByTestId("action-done")).toHaveTextContent("LOS-01 is now in off.");
    expect(fake.callsOf(SWITCH_ACTION).at(-1)).toMatchObject({
      params: { checkId: "chk_los-01" },
      body: { state: "off", reason: "Synthetic false positives" },
    });
    await waitFor(() => expect(fake.callsOf("GET /rules/checks").length).toBeGreaterThanOrEqual(3));
  });

  it("ignores kept fields of another action", async () => {
    keepForStepUp(PAGE, "POST /rules/changes/{changeId}/approve", { selfApprovalReason: "x" });
    const fake = fakeClient({ "GET /rules/checks": () => ready({ rows: [check()] }) });
    render(<CheckPage checkId="chk_los-01" pagePath={PAGE} roles={["ops"]} client={fake.client} />);
    await screen.findByTestId("check-facts");
    expect(screen.queryByTestId("action-notice")).toBeNull();
  });

  it("shows a refusal and the session-ended line", async () => {
    const fake = fakeClient({
      "GET /rules/checks": () => ready({ rows: [check()] }),
      [SWITCH_ACTION]: (_o, n) =>
        n === 1
          ? refused({ status: 409, code: "PROMOTION_REQUIRED" })
          : refused({ status: 401, code: "NOT_SIGNED_IN", kind: "session-ended" }),
    });
    render(<CheckPage checkId="chk_los-01" pagePath={PAGE} roles={["ops"]} client={fake.client} />);
    await screen.findByTestId("check-facts");
    fireEvent.click(screen.getByRole("radio", { name: "Off" }));
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "r" } });
    fireEvent.click(screen.getByRole("button", { name: "Switch now" }));
    expect(await screen.findByTestId("error-summary")).toBeInTheDocument();
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Switch now" }));
    });
    expect(await screen.findByTestId("session-ended")).toBeInTheDocument();
  });
});

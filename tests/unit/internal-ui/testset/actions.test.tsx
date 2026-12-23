/**
 * @jest-environment jsdom
 */
// internal-ui code-generation Steps 36 to 38 (W10, W13, W14; I4; BR2.3, BR4.5): reconciliation
// (save disabled until every difference is settled, reason and new-value checks), the two
// withdrawal pages (confirmation, code format, step-up keeping nothing) and the redaction flow.
// Every value is made up.
import "@testing-library/jest-dom";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { keepForStepUp } from "@/units/internal-ui/stepup/stepUpStore";
import { forgetTaken, stepUpAddress } from "@/units/internal-ui/stepup/useStepUp";
import { billPath, redactionPath, TEST_SET } from "@/units/internal-ui/testset/bills";
import { RedactionPage } from "@/units/internal-ui/testset/QuarantinePages";
import {
  differencesOf,
  labellersOf,
  ReconcilePage,
  reconcileBody,
  settlementProblem,
} from "@/units/internal-ui/testset/ReconcilePage";
import {
  codeProblem,
  WITHDRAW_BY_CODE_ACTION,
  WithdrawByCodePage,
  withdrawalOf,
  WithdrawPage,
} from "@/units/internal-ui/testset/WithdrawPage";
import { pictureAddress } from "@/units/internal-ui/uploads/PagePicture";
import { errorText, t, tf } from "@/text/catalogue";
import { fakeClient, ready, refused } from "../fakeClient";

jest.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

const ID = "tbl_QQQQQQQQQQQQQQQQQQQQQQ";

beforeEach(() => {
  window.sessionStorage.clear();
  forgetTaken();
});

describe("reconciliation", () => {
  const differences = [
    { differenceKey: "cell:1:1:amount", kind: "cell", first: "100", second: "1000" },
    { differenceKey: "issue:chk_los-01", kind: "issue", first: "1:1" },
  ];
  const fake = (save = () => ready(undefined, 201)) =>
    fakeClient({
      "GET /test-bills/{testBillId}/differences": () => ready({ differences }),
      "GET /test-bills/{testBillId}/labels": () =>
        ready({
          labels: [
            {
              labeller: "stf_RRRRRRRRRRRRRRRRRRRRRR",
              submittedAt: "2026-12-20T00:00:00Z",
              frozen: true,
              label: {},
            },
            {
              labeller: "stf_SSSSSSSSSSSSSSSSSSSSSS",
              submittedAt: "2026-12-21T00:00:00Z",
              frozen: true,
              label: {},
            },
          ],
        }),
      "POST /test-bills/{testBillId}/reconciliation": save,
    });
  const save = () => screen.getByRole("button", { name: t("internal.reconcile.save") });
  const settle = (row: HTMLElement, choice: string, reason: string) => {
    fireEvent.click(within(row).getByLabelText(choice));
    fireEvent.change(within(row).getByLabelText(t("internal.reconcile.reason")), {
      target: { value: reason },
    });
  };

  it("shows both values side by side with who labelled", async () => {
    render(
      <ReconcilePage testBillId={ID} pagePath={billPath(ID, "reconcile")} client={fake().client} />,
    );
    const rows = await screen.findAllByTestId("difference");
    expect(rows[0]).toHaveTextContent("100");
    expect(rows[0]).toHaveTextContent("1000");
    expect(rows[1]).toHaveTextContent(t("internal.reconcile.absent"));
    expect(await screen.findByTestId("reconcile-labellers")).toHaveTextContent(
      "stf_RRRRRRRRRRRRRRRRRRRRRR",
    );
  });

  it("keeps Save disabled, saying why, until every difference is settled and the reason given", async () => {
    const client = fake();
    render(
      <ReconcilePage testBillId={ID} pagePath={billPath(ID, "reconcile")} client={client.client} />,
    );
    const rows = await screen.findAllByTestId("difference");
    expect(save()).toBeDisabled();
    expect(screen.getByTestId("action-disabled-reason")).toHaveTextContent(
      tf("internal.reconcile.unsettled", { count: 2 }),
    );
    settle(rows[0]!, t("internal.reconcile.second"), "Printed total says 1000");
    settle(rows[1]!, t("internal.reconcile.new"), "Both missed line 2");
    expect(save()).toBeDisabled();
    fireEvent.change(within(rows[1]!).getByLabelText(t("internal.reconcile.value")), {
      target: { value: "1:1, 1:2" },
    });
    expect(screen.getByTestId("action-disabled-reason")).toHaveTextContent(
      t("internal.reconcile.need-overall"),
    );
    fireEvent.change(screen.getByLabelText(t("internal.reconcile.overall")), {
      target: { value: "Checked page 1" },
    });
    expect(save()).toBeEnabled();
    fireEvent.click(save());
    expect(await screen.findByTestId("action-done")).toHaveTextContent(
      t("internal.reconcile.done"),
    );
    expect(client.callsOf("POST /test-bills/{testBillId}/reconciliation")[0]!.body).toEqual({
      resolution: {
        settlements: [
          {
            differenceKey: "cell:1:1:amount",
            resolution: "second-label",
            reason: "Printed total says 1000",
          },
          {
            differenceKey: "issue:chk_los-01",
            resolution: "new-value",
            value: "1:1, 1:2",
            reason: "Both missed line 2",
          },
        ],
      },
      reason: "Checked page 1",
    });
  });

  it.each(["LABELS_INCOMPLETE", "ALREADY_RECONCILED"])(
    "shows %s with its catalogue text",
    async (code) => {
      const client = fakeClient({
        "GET /test-bills/{testBillId}/differences": () => refused({ status: 409, code }),
        "GET /test-bills/{testBillId}/labels": () => ready({ labels: [] }),
      });
      render(
        <ReconcilePage
          testBillId={ID}
          pagePath={billPath(ID, "reconcile")}
          client={client.client}
        />,
      );
      expect(await screen.findByTestId("load-state-failed")).toHaveTextContent(errorText(code));
    },
  );

  it("checks one settlement and builds the body with a public source", () => {
    expect(settlementProblem({ resolution: "", value: "", reason: "", publicSourceRef: "" })).toBe(
      "internal.reconcile.need-choice",
    );
    expect(
      settlementProblem({ resolution: "first-label", value: "", reason: " ", publicSourceRef: "" }),
    ).toBe("internal.reconcile.need-reason");
    expect(
      settlementProblem({
        resolution: "first-label",
        value: "",
        reason: "r",
        publicSourceRef: "s".repeat(501),
      }),
    ).toBe("internal.reconcile.source-long");
    expect(
      settlementProblem({ resolution: "first-label", value: "", reason: "r", publicSourceRef: "" }),
    ).toBeUndefined();
    const body = reconcileBody(
      [{ differenceKey: "k", kind: "cell" }],
      {
        k: {
          resolution: "first-label",
          value: "ignored",
          reason: " r ",
          publicSourceRef: " NPPA 2026 ",
        },
      },
      " why ",
    );
    expect(body).toEqual({
      resolution: {
        settlements: [
          {
            differenceKey: "k",
            resolution: "first-label",
            reason: "r",
            publicSourceRef: "NPPA 2026",
          },
        ],
      },
      reason: "why",
    });
    expect(differencesOf({ differences: [{ differenceKey: 1 }, null] })).toEqual([]);
    expect(labellersOf({ labels: [{ labeller: 2 }] })).toEqual([]);
  });

  it("lets agreeing labels be saved with the overall reason", async () => {
    const client = fakeClient({
      "GET /test-bills/{testBillId}/differences": () => ready({ differences: [] }),
      "GET /test-bills/{testBillId}/labels": () => ready({ labels: [] }),
      "POST /test-bills/{testBillId}/reconciliation": () => ready(undefined, 201),
    });
    render(
      <ReconcilePage testBillId={ID} pagePath={billPath(ID, "reconcile")} client={client.client} />,
    );
    expect(await screen.findByTestId("reconcile-none")).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(t("internal.reconcile.overall")), {
      target: { value: "Same" },
    });
    fireEvent.click(save());
    await screen.findByTestId("action-done");
  });
});

describe("WithdrawPage", () => {
  const page = (
    answer = () =>
      ready({ withdrawalId: "w1", testBillId: ID, backupExpiresAt: "2027-01-22T00:00:00Z" }, 202),
  ) => {
    const fake = fakeClient({ "POST /test-bills/{testBillId}/withdrawal": answer });
    render(
      <WithdrawPage testBillId={ID} pagePath={billPath(ID, "withdraw")} client={fake.client} />,
    );
    return fake;
  };
  const press = () =>
    fireEvent.click(screen.getByRole("button", { name: t("internal.withdraw.send") }));

  it("lists what will be deleted, confirms, then withdraws and says it is recorded", async () => {
    const fake = page();
    expect(screen.getByTestId("withdraw-list")).toHaveTextContent(t("internal.withdraw.labels"));
    press();
    const dialog = await screen.findByRole("alertdialog");
    expect(fake.calls).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("button", { name: t("internal.withdraw.send") }));
    expect(await screen.findByTestId("withdraw-done")).toHaveTextContent(
      tf("internal.withdraw.done", { id: ID }),
    );
    expect(fake.calls[0]!.options.body).toEqual({});
  });

  it("sends the contributor's code when given, and refuses a malformed one", async () => {
    const fake = page();
    const input = screen.getByLabelText(t("internal.withdraw.code-optional"));
    fireEvent.change(input, { target: { value: "AB-1" } });
    expect(screen.getByRole("button", { name: t("internal.withdraw.send") })).toBeDisabled();
    fireEvent.change(input, { target: { value: "AB12CD34EF" } });
    press();
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: t("internal.withdraw.send"),
      }),
    );
    await screen.findByTestId("withdraw-done");
    expect(fake.calls[0]!.options.body).toEqual({ referenceCode: "AB12CD34EF" });
  });

  it("shows a refusal and the session end", async () => {
    page(() => refused({ status: 404, code: "NOT_FOUND" }));
    press();
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: t("internal.withdraw.send"),
      }),
    );
    expect(await screen.findByTestId("error-summary")).toHaveTextContent(errorText("NOT_FOUND"));
  });

  it("ends the session when signed out", async () => {
    page(() => refused({ status: 401, code: "NOT_SIGNED_IN", kind: "session-ended" }));
    press();
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: t("internal.withdraw.send"),
      }),
    );
    expect(await screen.findByTestId("session-ended")).toBeInTheDocument();
  });

  it("reads a withdrawal answer and checks codes", () => {
    expect(withdrawalOf({ testBillId: ID, backupExpiresAt: "x" })).toEqual({
      testBillId: ID,
      backupExpiresAt: "x",
    });
    expect(withdrawalOf({})).toBeUndefined();
    expect(codeProblem("", false)).toBe(false);
    expect(codeProblem("", true)).toBe(true);
    expect(codeProblem("ABC123", true)).toBe(false);
  });
});

describe("WithdrawByCodePage", () => {
  const press = () =>
    fireEvent.click(screen.getByRole("button", { name: t("internal.withdrawals.send") }));

  it("needs a well-formed code, then withdraws every bill of the consent", async () => {
    const fake = fakeClient({
      "POST /withdrawals": () =>
        ready({
          withdrawals: [
            { withdrawalId: "w", testBillId: ID, backupExpiresAt: "2027-01-22T00:00:00Z" },
          ],
        }),
    });
    render(<WithdrawByCodePage client={fake.client} />);
    expect(screen.getByRole("button", { name: t("internal.withdrawals.send") })).toBeDisabled();
    fireEvent.change(screen.getByLabelText(t("internal.withdrawals.code")), {
      target: { value: "AB12CD34" },
    });
    press();
    expect(await screen.findByTestId("withdrawals-done")).toHaveTextContent(ID);
    expect(fake.calls[0]!.options.body).toEqual({ referenceCode: "AB12CD34" });
  });

  it("steps up keeping nothing: the code is never kept in the browser (BR2.3)", async () => {
    const navigate = jest.fn();
    const fake = fakeClient({
      "POST /withdrawals": () =>
        refused({ status: 401, code: "STEP_UP_REQUIRED", kind: "step-up" }),
    });
    render(<WithdrawByCodePage client={fake.client} navigate={navigate} />);
    fireEvent.change(screen.getByLabelText(t("internal.withdrawals.code")), {
      target: { value: "AB12CD34" },
    });
    press();
    fireEvent.click(await screen.findByRole("button", { name: t("internal.step-up.button") }));
    expect(navigate).toHaveBeenCalledWith(stepUpAddress(TEST_SET.withdrawals));
    const stored = Object.values({ ...window.sessionStorage }).join(" ");
    expect(stored).not.toContain("AB12CD34");
  });

  it("asks to type the code again after the step-up return", () => {
    keepForStepUp(TEST_SET.withdrawals, WITHDRAW_BY_CODE_ACTION, { referenceCode: "AB12CD34" });
    render(<WithdrawByCodePage client={fakeClient({}).client} />);
    expect(screen.getByTestId("action-notice")).toHaveTextContent(t("internal.withdrawals.retype"));
    expect(screen.getByLabelText(t("internal.withdrawals.code"))).toHaveValue("");
  });

  it("shows NOT_FOUND for an unknown code", async () => {
    const fake = fakeClient({
      "POST /withdrawals": () => refused({ status: 404, code: "NOT_FOUND" }),
    });
    render(<WithdrawByCodePage client={fake.client} />);
    fireEvent.change(screen.getByLabelText(t("internal.withdrawals.code")), {
      target: { value: "ZZ99ZZ99" },
    });
    press();
    expect(await screen.findByTestId("error-summary")).toHaveTextContent(errorText("NOT_FOUND"));
  });
});

describe("RedactionPage", () => {
  const original = {
    testBillId: ID,
    fileFormat: "pdf",
    pageCount: 2,
    storedAt: "2026-12-20T00:00:00Z",
    deleteBy: "2026-12-27T00:00:00Z",
  };
  const client = (redaction = () => ready({ state: "awaiting-check" })) =>
    fakeClient({
      "GET /quarantine": () => ready({ bills: [original] }),
      "POST /test-bills/{testBillId}/uploads": () =>
        ready({ uploadId: "upl_TTTTTTTTTTTTTTTTTTTTTT" }),
      "PUT /test-bills/{testBillId}/uploads/{uploadId}/chunks/{n}": () => ready(undefined, 204),
      "POST /test-bills/{testBillId}/uploads/{uploadId}/complete": () =>
        ready({ pageNumber: 1, sha256: "e".repeat(64) }),
      "POST /quarantine/{testBillId}/redaction": redaction,
    });
  beforeAll(() => {
    Object.defineProperty(Blob.prototype, "arrayBuffer", {
      configurable: true,
      value(this: Blob) {
        return new Promise<ArrayBuffer>((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result as ArrayBuffer);
          reader.readAsArrayBuffer(this);
        });
      },
    });
  });
  const fillCoverage = () => {
    const choose = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    choose(t("internal.add.format"), "photo");
    choose(t("internal.add.quality"), "poor");
    choose(t("internal.add.indian-state"), "goa");
    choose(t("internal.add.hospital-type"), "trust");
    choose(t("internal.add.procedure"), "cataract");
    choose(t("internal.add.bill-type"), "itemised");
    choose(t("internal.add.discharge"), "no");
  };
  const upload = async () => {
    fireEvent.change(screen.getByTestId("uploader-file"), {
      target: {
        files: [
          new File([Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], "p.png"),
        ],
      },
    });
    fireEvent.click(screen.getByRole("button", { name: t("internal.upload.send") }));
    await screen.findByTestId("redact-uploaded");
  };
  const save = () =>
    fireEvent.click(screen.getByRole("button", { name: t("internal.redact.save") }));

  it("shows the original pages from the quarantine route and needs redacted pages first", async () => {
    render(<RedactionPage testBillId={ID} pagePath={redactionPath(ID)} client={client().client} />);
    expect(await screen.findByTestId("page-picture")).toHaveAttribute(
      "src",
      pictureAddress("quarantine", ID, 1),
    );
    expect(screen.getByRole("button", { name: t("internal.redact.save") })).toBeDisabled();
    expect(screen.getByTestId("action-disabled-reason")).toHaveTextContent(
      t("internal.redact.need-pages"),
    );
  });

  it("uploads on the bill's own routes, checks coverage, confirms, then saves the redaction", async () => {
    const fake = client();
    render(<RedactionPage testBillId={ID} pagePath={redactionPath(ID)} client={fake.client} />);
    await screen.findByTestId("uploader");
    await upload();
    expect(fake.callsOf("POST /test-bills/{testBillId}/uploads")[0]!.params).toEqual({
      testBillId: ID,
    });
    save();
    expect(screen.getAllByTestId("field-problem").length).toBeGreaterThan(0);
    fillCoverage();
    save();
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: t("internal.redact.confirm") }));
    await waitFor(() =>
      expect(screen.getByTestId("action-notice")).toHaveTextContent(t("internal.redact.confirmed")),
    );
    expect(fake.callsOf("POST /quarantine/{testBillId}/redaction")).toHaveLength(0);
    save();
    expect(await screen.findByTestId("redact-saved")).toBeInTheDocument();
    expect(fake.callsOf("POST /quarantine/{testBillId}/redaction")[0]!.body).toEqual({
      coverage: {
        documentFormat: "photo",
        captureQuality: "poor",
        indianState: "goa",
        hospitalType: "trust",
        procedureType: "cataract",
        billType: "itemised",
        hasDischargeSummary: false,
      },
    });
  });

  it("asks to confirm again after a refusal", async () => {
    const fake = client(() => refused({ status: 404, code: "NOT_FOUND" }));
    render(<RedactionPage testBillId={ID} pagePath={redactionPath(ID)} client={fake.client} />);
    await screen.findByTestId("uploader");
    await upload();
    fillCoverage();
    save();
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", {
        name: t("internal.redact.confirm"),
      }),
    );
    await screen.findByTestId("action-notice");
    save();
    expect(await screen.findByTestId("error-summary")).toHaveTextContent(errorText("NOT_FOUND"));
    save();
    expect(await screen.findByRole("alertdialog")).toBeInTheDocument();
  });

  it("says when the bill is not in quarantine", async () => {
    const fake = fakeClient({ "GET /quarantine": () => ready({ bills: [] }) });
    render(<RedactionPage testBillId={ID} pagePath={redactionPath(ID)} client={fake.client} />);
    expect(await screen.findByTestId("redact-missing")).toHaveTextContent(
      t("internal.redact.missing"),
    );
  });
});

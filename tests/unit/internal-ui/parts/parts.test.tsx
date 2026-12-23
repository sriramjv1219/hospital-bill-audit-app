/**
 * @jest-environment jsdom
 */
// internal-ui code-generation Step 17 (W3, W4; BR2.1, BR6.2): the shared parts: catalogue text by
// code, the one-press action, the step-up prompt, tables, badges, reasons, money and dates.
import "@testing-library/jest-dom";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { CallFailure, CallResult } from "@/units/internal-ui/api/ApiClient";
import { ActionPanel } from "@/units/internal-ui/parts/ActionPanel";
import { ConfirmDialog } from "@/units/internal-ui/parts/ConfirmDialog";
import { DataTable } from "@/units/internal-ui/parts/DataTable";
import { DateTime } from "@/units/internal-ui/parts/DateTime";
import { ErrorSummary, messageFor } from "@/units/internal-ui/parts/ErrorSummary";
import { Money } from "@/units/internal-ui/parts/Money";
import { REASON_MAX, ReasonField } from "@/units/internal-ui/parts/ReasonField";
import { StateBadge } from "@/units/internal-ui/parts/StateBadge";
import { StepUpPrompt } from "@/units/internal-ui/parts/StepUpPrompt";
import { Text } from "@/units/internal-ui/parts/Text";
import { errorText, t } from "@/text/catalogue";

const failure = (over: Partial<CallFailure>): CallFailure => ({
  ok: false,
  status: 409,
  code: "DRAFT_STALE",
  kind: "refused",
  ...over,
});
const ok: CallResult = { ok: true, status: 200, data: {}, headers: new Headers() };

describe("messageFor and ErrorSummary", () => {
  it("chooses catalogue text by code, never the server reason", () => {
    expect(messageFor({ code: "ROLE_DENIED" })).toBe(t("internal.role-denied"));
    expect(messageFor({ code: "NETWORK" })).toBe(errorText("STORE_UNAVAILABLE"));
    expect(messageFor({ code: "TIMEOUT" })).toBe(errorText("STORE_UNAVAILABLE"));
    expect(messageFor({ code: "PAUSED" })).toBe(errorText("RATE_LIMITED"));
    expect(messageFor({ code: "DRAFT_STALE" })).toBe(errorText("DRAFT_STALE"));
    expect(messageFor({ code: "SOMETHING_NEW" })).toBe(errorText("INTERNAL"));
  });

  it("draws nothing without an error", () => {
    const { container } = render(<ErrorSummary error={undefined} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("is an alert that takes focus and lists the problems by field", () => {
    render(
      <ErrorSummary
        error={failure({
          code: "VALIDATION_FAILED",
          problems: [{ field: "reason", reason: "too long" }, { key: "LOS-01" }],
        })}
      />,
    );
    const alert = screen.getByRole("alert");
    expect(alert).toHaveFocus();
    expect(alert).toHaveTextContent(t("internal.error-summary"));
    expect(screen.getByText("reason: is not accepted")).toBeInTheDocument();
    expect(screen.queryByText(/too long/)).toBeNull();
    expect(screen.getByText("LOS-01")).toBeInTheDocument();
  });

  it("adds the wait line on a 429 and does not take focus when asked not to", () => {
    render(<ErrorSummary error={failure({ code: "RATE_LIMITED" })} focus={false} />);
    expect(screen.getByText(t("internal.rate-limited-wait"))).toBeInTheDocument();
    expect(screen.getByRole("alert")).not.toHaveFocus();
  });
});

describe("ActionPanel", () => {
  it("sends once while sending, says Sending… and then shows done", async () => {
    let finish: ((r: CallResult) => void) | undefined;
    const run = jest.fn(() => new Promise<CallResult>((resolve) => (finish = resolve)));
    const onDone = jest.fn();
    render(
      <ActionPanel
        label="Save"
        run={run}
        onDone={onDone}
        onStepUp={jest.fn()}
        onSessionEnded={jest.fn()}
        doneText="Saved"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    const sending = screen.getByRole("button", { name: t("internal.sending") });
    expect(sending).toBeDisabled();
    fireEvent.click(sending);
    expect(run).toHaveBeenCalledTimes(1);
    await act(async () => finish!(ok));
    expect(onDone).toHaveBeenCalledWith(ok);
    expect(screen.getByRole("status")).toHaveTextContent("Saved");
  });

  it("shows the catalogue text of a refusal and lets the person try again", async () => {
    const run = jest.fn().mockResolvedValue(failure({ code: "DRAFT_STALE" }));
    render(
      <ActionPanel label="Save" run={run} onStepUp={jest.fn()} onSessionEnded={jest.fn()}>
        <input aria-label="kept" defaultValue="typed" />
      </ActionPanel>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(errorText("DRAFT_STALE"));
    expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
    expect(screen.getByLabelText("kept")).toHaveValue("typed");
  });

  it("shows the step-up prompt and passes the address on", async () => {
    const onStepUp = jest.fn();
    const run = jest
      .fn()
      .mockResolvedValue(
        failure({ status: 401, code: "STEP_UP_REQUIRED", kind: "step-up", stepUpAddress: "/s" }),
      );
    render(<ActionPanel label="Go" run={run} onStepUp={onStepUp} onSessionEnded={jest.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    fireEvent.click(await screen.findByRole("button", { name: t("internal.step-up.button") }));
    expect(onStepUp).toHaveBeenCalledWith("/s");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("hands a session end to the page", async () => {
    const onSessionEnded = jest.fn();
    const run = jest
      .fn()
      .mockResolvedValue(failure({ status: 401, code: "NOT_SIGNED_IN", kind: "session-ended" }));
    render(
      <ActionPanel label="Go" run={run} onStepUp={jest.fn()} onSessionEnded={onSessionEnded} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Go" }));
    await waitFor(() => expect(onSessionEnded).toHaveBeenCalled());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("can be disabled", () => {
    render(
      <ActionPanel
        label="Go"
        run={jest.fn()}
        onStepUp={jest.fn()}
        onSessionEnded={jest.fn()}
        disabled
      />,
    );
    expect(screen.getByRole("button", { name: "Go" })).toBeDisabled();
  });
});

describe("StepUpPrompt", () => {
  it("says a fresh second factor is needed and confirms", () => {
    const onConfirm = jest.fn();
    render(<StepUpPrompt onConfirm={onConfirm} />);
    expect(screen.getByRole("status")).toHaveTextContent(t("internal.step-up.needed"));
    fireEvent.click(screen.getByRole("button", { name: t("internal.step-up.button") }));
    expect(onConfirm).toHaveBeenCalled();
  });
});

describe("ConfirmDialog", () => {
  it("asks, focuses Cancel and confirms", async () => {
    const onConfirm = jest.fn();
    const onOpenChange = jest.fn();
    render(
      <ConfirmDialog
        open
        onOpenChange={onOpenChange}
        title="Withdraw?"
        description="It cannot be undone."
        confirmLabel="Withdraw"
        onConfirm={onConfirm}
        destructive
      />,
    );
    const dialog = await screen.findByRole("alertdialog", { name: "Withdraw?" });
    expect(dialog).toHaveAttribute("data-testid", "confirm-dialog");
    await waitFor(() =>
      expect(screen.getByRole("button", { name: t("internal.confirm.cancel") })).toHaveFocus(),
    );
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    expect(onConfirm).toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("draws nothing when closed", () => {
    render(
      <ConfirmDialog
        open={false}
        onOpenChange={jest.fn()}
        title="T"
        description="D"
        confirmLabel="C"
        onConfirm={jest.fn()}
      />,
    );
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();
  });
});

describe("DataTable", () => {
  const columns = [
    { header: "Check", cell: (r: { id: string; state: string }) => r.id },
    { header: "State", cell: (r: { id: string; state: string }) => r.state },
  ];

  it("draws named columns and a row header for each row", () => {
    render(
      <DataTable
        caption="Checks"
        columns={columns}
        rows={[
          { id: "LOS-01", state: "live" },
          { id: "LOS-02", state: "off" },
        ]}
        rowKey={(r) => r.id}
      />,
    );
    expect(screen.getByRole("table", { name: "Checks" })).toBeInTheDocument();
    expect(screen.getAllByRole("columnheader").map((c) => c.textContent)).toEqual([
      "Check",
      "State",
    ]);
    expect(screen.getByRole("rowheader", { name: "LOS-01" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "off" })).toBeInTheDocument();
  });

  it("says when there is nothing to show", () => {
    render(<DataTable caption="Checks" columns={columns} rows={[]} rowKey={(r) => r.id} />);
    expect(screen.getByRole("cell", { name: t("internal.table.empty") })).toHaveAttribute(
      "colspan",
      "2",
    );
  });

  it("offers Show more and shows loading while it loads", () => {
    const onMore = jest.fn();
    const { rerender } = render(
      <DataTable caption="C" columns={columns} rows={[]} rowKey={(r) => r.id} onMore={onMore} />,
    );
    fireEvent.click(screen.getByRole("button", { name: t("internal.table.more") }));
    expect(onMore).toHaveBeenCalled();
    rerender(
      <DataTable
        caption="C"
        columns={columns}
        rows={[]}
        rowKey={(r) => r.id}
        onMore={onMore}
        loadingMore
      />,
    );
    expect(screen.getByRole("button", { name: t("common.loading") })).toBeDisabled();
  });
});

describe("StateBadge", () => {
  it.each([
    ["live", "Live", "border-primary"],
    ["off", "Off", "border-destructive"],
    ["shadow", "Shadow", "border-border-input"],
  ])("draws %s as text with its tone", (state, text, cls) => {
    render(<StateBadge state={state} />);
    const badge = screen.getByTestId("state-badge");
    expect(badge).toHaveTextContent(text);
    expect(badge).toHaveClass(cls);
    expect(badge).toHaveAttribute("data-state", state);
  });

  it("shows an unknown state's own word", () => {
    render(<StateBadge state="brand-new" />);
    expect(screen.getByTestId("state-badge")).toHaveTextContent("brand-new");
  });
});

describe("ReasonField", () => {
  it("is a required, labelled and described textarea with a count", () => {
    const onChange = jest.fn();
    render(<ReasonField value="abc" onChange={onChange} invalid />);
    const area = screen.getByRole("textbox", { name: t("internal.reason.label") });
    expect(area).toBeRequired();
    expect(area).toHaveAttribute("maxlength", String(REASON_MAX));
    expect(area).toHaveAttribute("aria-invalid", "true");
    expect(area).toHaveAccessibleDescription(expect.stringContaining(t("internal.reason.hint")));
    expect(screen.getByText(`3 / ${REASON_MAX}`)).toHaveAttribute("aria-live", "polite");
    fireEvent.change(area, { target: { value: "x".repeat(REASON_MAX + 5) } });
    expect(onChange).toHaveBeenCalledWith("x".repeat(REASON_MAX));
  });

  it("is not marked invalid by default", () => {
    render(<ReasonField value="" onChange={jest.fn()} disabled />);
    const area = screen.getByRole("textbox");
    expect(area).not.toHaveAttribute("aria-invalid");
    expect(area).toBeDisabled();
  });
});

describe("Money, DateTime and Text", () => {
  it("writes whole paise as rupees and a dash for anything else", () => {
    const { rerender } = render(<Money paise={123456} />);
    expect(screen.getByTestId("money").textContent).toMatch(/1,234\.56/);
    rerender(<Money paise={BigInt(12)} />);
    expect(screen.getByTestId("money")).toBeInTheDocument();
    for (const bad of [null, undefined, 1.5]) {
      rerender(<Money paise={bad} />);
      expect(screen.getByLabelText("no amount")).toHaveTextContent("—");
    }
  });

  it("writes an instant in IST inside <time>, and a dash for a bad value", () => {
    const { container, rerender } = render(<DateTime value="2026-12-23T04:30:00.000Z" />);
    const time = container.querySelector("time")!;
    expect(time).toHaveAttribute("dateTime", "2026-12-23T04:30:00.000Z");
    expect(time.textContent).toMatch(/2026/);
    rerender(<DateTime value="2026-12-23T04:30:00.000Z" dateOnly />);
    expect(container.querySelector("time")!.textContent).toMatch(/2026/);
    for (const bad of [null, "", "not a date"]) {
      rerender(<DateTime value={bad} />);
      expect(screen.getByLabelText("no date")).toHaveTextContent("—");
    }
  });

  it("draws a catalogue entry", () => {
    render(<Text k="internal.title" />);
    expect(screen.getByText(t("internal.title"))).toBeInTheDocument();
  });
});

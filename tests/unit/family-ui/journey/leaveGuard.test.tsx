/**
 * @jest-environment jsdom
 */
// family-ui code generation Step 43 (US7.1; BR7.6; AC7.1.2, AC7.1.3): the leave prompt while a full
// report is unsaved or out of date, removed on save and before every ending.
import { act, render } from "@testing-library/react";
import { endTab } from "@/units/family-ui/journey/endTab";
import { askBeforeLeaving, LeaveGuard } from "@/units/family-ui/journey/LeaveGuard";
import { reportUnsaved } from "@/units/family-ui/journey/selectors";
import { INITIAL_STATE, journeyReducer } from "@/units/family-ui/journey/store";
import { fullReport } from "../../../fixtures/synthetic/family-ui/reports";

function leaving(): Event & { returnValue?: unknown } {
  const event = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(event);
  return event;
}

describe("LeaveGuard", () => {
  it("asks only while active", () => {
    const view = render(<LeaveGuard active={false} />);
    expect(leaving().defaultPrevented).toBe(false);
    view.rerender(<LeaveGuard active />);
    expect(leaving().defaultPrevented).toBe(true);
    view.rerender(<LeaveGuard active={false} />);
    expect(leaving().defaultPrevented).toBe(false);
  });

  it("is removed by an ending before its full load", () => {
    render(<LeaveGuard active />);
    const replace = jest.fn(() => {
      // At the moment of the load the prompt is already gone.
      expect(leaving().defaultPrevented).toBe(false);
    });
    act(() => endTab("done", { wipe: () => undefined, replace }));
    expect(replace).toHaveBeenCalledWith("/?end=done");
  });

  it("sets the event as the browser needs", () => {
    const event = new Event("beforeunload", { cancelable: true }) as BeforeUnloadEvent;
    askBeforeLeaving(event);
    expect(event.defaultPrevented).toBe(true);
  });
});

describe("when the prompt is wanted (reportUnsaved)", () => {
  const withReport = journeyReducer(INITIAL_STATE, { type: "report", report: fullReport() });

  it("is wanted for an unsaved full report, not once saved, and again when out of date", () => {
    expect(reportUnsaved(INITIAL_STATE)).toBe(false);
    expect(reportUnsaved(withReport)).toBe(true);
    const revision = withReport.report!.revision;
    const saved = journeyReducer(withReport, { type: "saved", revision });
    expect(reportUnsaved(saved)).toBe(false);
    const newer = journeyReducer(saved, {
      type: "report",
      report: { ...fullReport(), revision: revision + 1 },
    });
    expect(reportUnsaved(newer)).toBe(true);
  });
});

/**
 * @jest-environment jsdom
 */
// family-ui code generation Step 17 (BR9.3, BR10.3 to BR10.7; frontend-components section 3): the
// shared parts' roles and names, error links, no pre-selection, target sizes and test IDs.
import "@testing-library/jest-dom";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { AlertBox } from "@/units/family-ui/parts/AlertBox";
import { CheckField } from "@/units/family-ui/parts/CheckField";
import { ChoiceGroup } from "@/units/family-ui/parts/ChoiceGroup";
import { ClassLabel } from "@/units/family-ui/parts/ClassLabel";
import { ConfirmDialog } from "@/units/family-ui/parts/ConfirmDialog";
import { FieldError } from "@/units/family-ui/parts/FieldError";
import { Money } from "@/units/family-ui/parts/Money";
import { ProgressSteps } from "@/units/family-ui/parts/ProgressSteps";
import { SelectField } from "@/units/family-ui/parts/SelectField";
import { SheetPanel } from "@/units/family-ui/parts/SheetPanel";
import { ShowMore } from "@/units/family-ui/parts/ShowMore";
import { StatusRegion } from "@/units/family-ui/parts/StatusRegion";

const STAGES = [
  {
    value: "still-in-hospital",
    label: "Still in hospital",
    testId: "upload-stage-still-in-hospital",
  },
  { value: "at-discharge", label: "At discharge", testId: "upload-stage-at-discharge" },
];

describe("ProgressSteps", () => {
  it("is a list named Progress with the current step marked and read in full", () => {
    render(<ProgressSteps current="review" />);
    const list = screen.getByRole("list", { name: "Progress" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(3);
    expect(items[1]).toHaveAttribute("aria-current", "step");
    expect(items[0]).not.toHaveAttribute("aria-current");
    expect(items[1]).toHaveTextContent("Step 2 of 3: Review, current step");
    expect(items[0]).toHaveTextContent("Step 1 of 3: Upload, done");
    expect(items[2]).toHaveTextContent("Step 3 of 3: Report");
    expect(screen.getByTestId("shell-step-review")).toBe(items[1]);
  });
});

describe("ChoiceGroup", () => {
  it("is a fieldset with a legend and no choice made", () => {
    render(
      <ChoiceGroup
        name="stage"
        legend="When are you checking?"
        options={STAGES}
        onChange={jest.fn()}
      />,
    );
    const group = screen.getByRole("group", { name: "When are you checking?" });
    for (const radio of within(group).getAllByRole("radio")) expect(radio).not.toBeChecked();
  });

  it("reports the chosen value and shows it checked", () => {
    const onChange = jest.fn();
    const { rerender } = render(
      <ChoiceGroup name="stage" legend="When?" options={STAGES} onChange={onChange} />,
    );
    fireEvent.click(screen.getByTestId("upload-stage-at-discharge"));
    expect(onChange).toHaveBeenCalledWith("at-discharge");
    rerender(
      <ChoiceGroup
        name="stage"
        legend="When?"
        options={STAGES}
        value="at-discharge"
        onChange={onChange}
      />,
    );
    expect(screen.getByRole("radio", { name: "At discharge" })).toBeChecked();
  });

  it("links its error and marks the group invalid", () => {
    render(
      <ChoiceGroup
        name="stage"
        legend="When?"
        options={STAGES}
        error="Please choose an answer."
        onChange={jest.fn()}
      />,
    );
    const group = screen.getByRole("group", { name: "When?" });
    expect(group).toHaveAttribute("aria-invalid", "true");
    expect(group).toHaveAccessibleDescription("Please choose an answer.");
  });

  it("gives every choice a target at least 44 px tall", () => {
    render(<ChoiceGroup name="stage" legend="When?" options={STAGES} onChange={jest.fn()} />);
    for (const radio of screen.getAllByRole("radio"))
      expect(radio.closest("label")!.className).toMatch(/min-h-11/);
  });
});

describe("CheckField", () => {
  it("is a labelled tick box, never pre-ticked, with its error linked", () => {
    const onChange = jest.fn();
    render(
      <CheckField
        id="consent"
        label="I agree"
        checked={false}
        error="Please tick this box to continue."
        onChange={onChange}
        testId="consent-agree"
      />,
    );
    const box = screen.getByRole("checkbox", { name: "I agree" });
    expect(box).not.toBeChecked();
    expect(box).toHaveAccessibleDescription("Please tick this box to continue.");
    expect(box).toHaveAttribute("aria-invalid", "true");
    fireEvent.click(box);
    expect(onChange).toHaveBeenCalledWith(true);
    expect(box.closest("label")!.className).toMatch(/min-h-11/);
  });
});

describe("FieldError", () => {
  it("draws nothing without text and a paragraph with its ID otherwise", () => {
    const { container, rerender } = render(<FieldError id="e1" />);
    expect(container).toBeEmptyDOMElement();
    rerender(<FieldError id="e1" text="Please fill in" />);
    expect(screen.getByText("Please fill in")).toHaveAttribute("id", "e1");
  });
});

describe("ShowMore", () => {
  it("reads 'More detail' closed and 'Less detail' open", () => {
    const onOpen = jest.fn();
    const { container } = render(
      <ShowMore testId="start-more-detail" onOpen={onOpen}>
        <p>Full notice</p>
      </ShowMore>,
    );
    const details = container.querySelector("details")!;
    expect(screen.getByText("More detail")).toBeInTheDocument();
    details.open = true;
    fireEvent(details, new Event("toggle"));
    expect(screen.getByText("Less detail")).toBeInTheDocument();
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("uses a given summary", () => {
    render(
      <ShowMore summary="Other things you may ask about (5)">
        <p>x</p>
      </ShowMore>,
    );
    expect(screen.getByText("Other things you may ask about (5)").tagName).toBe("SUMMARY");
  });
});

describe("SelectField", () => {
  it("is a labelled select starting on 'Choose…', and answers undefined for it", () => {
    const onChange = jest.fn();
    render(
      <SelectField
        id="reason"
        label="Reason (optional)"
        options={[{ value: "amount-wrong", label: "The amount is wrong" }]}
        onChange={onChange}
        testId="finding-reason"
      />,
    );
    const select = screen.getByRole("combobox", { name: "Reason (optional)" });
    expect(select).toHaveValue("");
    fireEvent.change(select, { target: { value: "amount-wrong" } });
    expect(onChange).toHaveBeenLastCalledWith("amount-wrong");
    fireEvent.change(select, { target: { value: "" } });
    expect(onChange).toHaveBeenLastCalledWith(undefined);
  });
});

describe("AlertBox and StatusRegion", () => {
  it("draws an error as an alert with its action, and information as a status", () => {
    const onClick = jest.fn();
    const { rerender } = render(
      <AlertBox
        tone="error"
        text="Something went wrong."
        action={{ label: "Try again", onClick, testId: "report-try-again" }}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Something went wrong.");
    expect(screen.getByRole("alert").className).toMatch(/alert-error/);
    fireEvent.click(screen.getByTestId("report-try-again"));
    expect(onClick).toHaveBeenCalled();
    rerender(<AlertBox tone="info" text="Your bill is being checked." />);
    expect(screen.getByRole("status")).toHaveTextContent("Your bill is being checked.");
    expect(screen.getByRole("status").className).not.toMatch(/alert-error/);
  });

  it("keeps a polite live region in the page, empty until there is text", () => {
    const { rerender } = render(<StatusRegion testId="upload-status" />);
    const region = screen.getByTestId("upload-status");
    expect(region).toHaveAttribute("aria-live", "polite");
    expect(region).toBeEmptyDOMElement();
    rerender(<StatusRegion testId="upload-status" text="Done" />);
    expect(region).toHaveTextContent("Done");
  });
});

describe("Money and ClassLabel", () => {
  it("writes paise with ₹ and lakh grouping in tabular figures", () => {
    render(<Money paise={24_860_000} testId="progress-total" />);
    expect(screen.getByTestId("progress-total")).toHaveTextContent("₹2,48,600");
    expect(screen.getByTestId("progress-total").className).toMatch(/tabular-nums/);
  });

  it.each(["Likely error", "Worth asking", "Explained"] as const)(
    "writes the class %s in text, with its icon hidden",
    (classText) => {
      render(<ClassLabel classText={classText} testId="report-class" />);
      const label = screen.getByTestId("report-class");
      expect(label).toHaveTextContent(classText);
      expect(label.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
      expect(label.className).not.toMatch(/primary/);
    },
  );
});

describe("ConfirmDialog", () => {
  function Harness({ onConfirm = jest.fn(), onCancel = jest.fn() }) {
    return (
      <ConfirmDialog
        open
        title="1 line still needs a look"
        text="Findings that depend on it will be left out."
        confirmLabel="Continue anyway"
        cancelLabel="Look now"
        onConfirm={onConfirm}
        onCancel={onCancel}
        testId="confirm-left"
      />
    );
  }

  it("is an alert dialog with its title and text, focus starting on Cancel", async () => {
    render(<Harness />);
    const dialog = await screen.findByRole("alertdialog", { name: "1 line still needs a look" });
    expect(dialog).toHaveAccessibleDescription("Findings that depend on it will be left out.");
    await waitFor(() => expect(screen.getByTestId("confirm-left-cancel")).toHaveFocus());
  });

  it("confirms with its action and cancels with Cancel or Escape", async () => {
    const onConfirm = jest.fn();
    const onCancel = jest.fn();
    render(<Harness onConfirm={onConfirm} onCancel={onCancel} />);
    fireEvent.click(await screen.findByTestId("confirm-left-confirm"));
    expect(onConfirm).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(await screen.findByRole("alertdialog"), { key: "Escape" });
    await waitFor(() => expect(onCancel).toHaveBeenCalled());
  });
});

describe("SheetPanel", () => {
  it("is a dialog with its title that closes on Escape", async () => {
    const onClose = jest.fn();
    render(
      <SheetPanel
        title="Before you take the photo"
        open
        onClose={onClose}
        testId="upload-camera-tips"
      >
        <p>Lay the page flat</p>
      </SheetPanel>,
    );
    const dialog = await screen.findByRole("dialog", { name: "Before you take the photo" });
    expect(dialog).toHaveAttribute("data-testid", "upload-camera-tips");
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });
});

describe("test IDs", () => {
  it("name every element <screen>-<element> in kebab case", () => {
    render(
      <>
        <ProgressSteps current="upload" />
        <ChoiceGroup
          name="stage"
          legend="When?"
          options={STAGES}
          onChange={jest.fn()}
          testId="upload-stage"
        />
      </>,
    );
    for (const el of document.querySelectorAll("[data-testid]")) {
      expect(el.getAttribute("data-testid")).toMatch(/^[a-z]+(-[a-z0-9]+)+$/);
    }
  });
});

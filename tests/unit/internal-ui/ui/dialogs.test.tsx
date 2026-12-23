/**
 * @jest-environment jsdom
 */
// internal-ui code-generation Step 16 (Q1): the two Radix dialogs: roles, focus kept inside, Escape
// closes, focus returns to the trigger, and the scroll lock's `<style>` carries the nonce set
// through `get-nonce`.
import "@testing-library/jest-dom";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { setNonce } from "get-nonce";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";

function PlainDialog() {
  return (
    <Dialog>
      <DialogTrigger>Open</DialogTrigger>
      <DialogContent>
        <DialogTitle>Details</DialogTitle>
        <DialogDescription>About this check</DialogDescription>
        <button type="button">Inside</button>
        <DialogClose>Close</DialogClose>
      </DialogContent>
    </Dialog>
  );
}

function Confirm({ onConfirm }: { readonly onConfirm: () => void }) {
  return (
    <AlertDialog>
      <AlertDialogTrigger>Withdraw</AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogTitle>Withdraw this bill?</AlertDialogTitle>
        <AlertDialogDescription>It leaves the test set.</AlertDialogDescription>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <AlertDialogAction destructive onClick={onConfirm}>
          Withdraw bill
        </AlertDialogAction>
      </AlertDialogContent>
    </AlertDialog>
  );
}

describe("Dialog", () => {
  it("opens a named modal dialog with its description", async () => {
    render(<PlainDialog />);
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    const dialog = await screen.findByRole("dialog", { name: "Details" });
    expect(dialog).toHaveAccessibleDescription("About this check");
    expect(dialog).toHaveAttribute("data-slot", "dialog-content");
  });

  it("moves focus inside and returns it to the trigger on Escape", async () => {
    render(<PlainDialog />);
    const trigger = screen.getByRole("button", { name: "Open" });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("closes from its close button", async () => {
    render(<PlainDialog />);
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    fireEvent.click(await screen.findByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("gives the scroll lock's style element the page nonce", async () => {
    setNonce("AAAAAAAAAAAAAAAAAAAAAA==");
    render(<PlainDialog />);
    fireEvent.click(screen.getByRole("button", { name: "Open" }));
    await screen.findByRole("dialog");
    const styles = [...document.querySelectorAll("style")];
    expect(styles.length).toBeGreaterThan(0);
    expect(styles.every((s) => s.getAttribute("nonce") === "AAAAAAAAAAAAAAAAAAAAAA==")).toBe(true);
  });
});

describe("AlertDialog", () => {
  it("is an alertdialog whose focus starts on Cancel", async () => {
    render(<Confirm onConfirm={jest.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Withdraw this bill?" });
    expect(dialog).toHaveAccessibleDescription("It leaves the test set.");
    await waitFor(() => expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus());
  });

  it("confirms through the action and closes", async () => {
    const onConfirm = jest.fn();
    render(<Confirm onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
    const action = await screen.findByRole("button", { name: "Withdraw bill" });
    expect(action).toHaveClass("bg-destructive", "min-h-11", "min-w-11");
    fireEvent.click(action);
    expect(onConfirm).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  });

  it("cancels without confirming and returns focus to the trigger", async () => {
    const onConfirm = jest.fn();
    render(<Confirm onConfirm={onConfirm} />);
    const trigger = screen.getByRole("button", { name: "Withdraw" });
    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("draws a non-destructive action in the primary colour", async () => {
    render(
      <AlertDialog defaultOpen>
        <AlertDialogContent>
          <AlertDialogTitle>Sure?</AlertDialogTitle>
          <AlertDialogDescription>Yes</AlertDialogDescription>
          <AlertDialogAction>OK</AlertDialogAction>
        </AlertDialogContent>
      </AlertDialog>,
    );
    expect(await screen.findByRole("button", { name: "OK" })).toHaveClass("bg-primary");
  });
});

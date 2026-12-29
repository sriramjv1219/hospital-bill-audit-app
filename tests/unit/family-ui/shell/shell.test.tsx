/**
 * @jest-environment jsdom
 */
// family-ui code generation Step 17 (BR10.1 to BR10.7; frontend-components sections 2 and 9): the
// skip link, the header and its steps, main, and the footer's two dialogs.
import "@testing-library/jest-dom";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import path from "node:path";
import { TEXT } from "@/text/catalogue";
import { FamilyFooter } from "@/units/family-ui/shell/FamilyFooter";
import { FamilyFrame, stepOf } from "@/units/family-ui/shell/FamilyFrame";
import { FamilyHeader } from "@/units/family-ui/shell/FamilyHeader";
import { SkipLink } from "@/units/family-ui/shell/SkipLink";

let pathname = "/upload";
jest.mock("next/navigation", () => ({ usePathname: () => pathname }));

describe("SkipLink", () => {
  it("is a link to #content named 'Skip to content'", () => {
    render(<SkipLink />);
    const link = screen.getByRole("link", { name: "Skip to content" });
    expect(link).toHaveAttribute("href", "#content");
    expect(link).toHaveAttribute("data-testid", "shell-skip-link");
    expect(link.className).toMatch(/focus:not-sr-only/);
  });
});

describe("FamilyFrame", () => {
  it("puts the skip link first, then the header, main#content and the footer", () => {
    const { container } = render(
      <FamilyFrame>
        <h1>Screen</h1>
      </FamilyFrame>,
    );
    const first = container.querySelector("a, button, input, select, textarea, summary");
    expect(first).toHaveAttribute("data-testid", "shell-skip-link");
    const main = screen.getByRole("main");
    expect(main).toHaveAttribute("id", "content");
    expect(within(main).getByRole("heading", { name: "Screen" })).toBeInTheDocument();
    expect(screen.getByRole("banner")).toBeInTheDocument();
    expect(screen.getByRole("contentinfo")).toBeInTheDocument();
  });

  it("shows the step for the address and none before upload", () => {
    pathname = "/confirm";
    const { rerender } = render(<FamilyFrame>x</FamilyFrame>);
    expect(screen.getByRole("list", { name: "Progress" })).toBeInTheDocument();
    pathname = "/consent";
    rerender(<FamilyFrame>y</FamilyFrame>);
    expect(screen.queryByRole("list", { name: "Progress" })).not.toBeInTheDocument();
  });

  it.each([
    ["/", undefined],
    ["/consent", undefined],
    ["/upload", "upload"],
    ["/progress", "review"],
    ["/confirm", "review"],
    ["/report", "report"],
    ["/report/lines", "report"],
    ["/report/letters", "report"],
    ["/report/desk-summary", undefined],
    ["/finish", "report"],
  ])("gives %s the step %s", (address, step) => {
    expect(stepOf(address)).toBe(step);
  });

  it("keeps /upload at Report in adding mode (BR4.14)", () => {
    expect(stepOf("/upload", true)).toBe("report");
    expect(stepOf("/progress", true)).toBe("review");
  });

  it("draws the Discard slot only when the screen gives one", () => {
    pathname = "/upload";
    const { rerender } = render(<FamilyFrame>x</FamilyFrame>);
    expect(screen.queryByTestId("shell-discard")).not.toBeInTheDocument();
    rerender(
      <FamilyFrame
        discard={<button data-testid="shell-discard">{TEXT["family.shell.discard"]}</button>}
      >
        x
      </FamilyFrame>,
    );
    expect(screen.getByTestId("shell-discard")).toHaveTextContent("Discard everything");
  });
});

describe("FamilyHeader", () => {
  it("names the app and has no step on screens without one", () => {
    render(<FamilyHeader />);
    expect(screen.getByTestId("shell-app-name")).toHaveTextContent(TEXT["app.title"]);
    expect(screen.queryByTestId("shell-steps")).not.toBeInTheDocument();
  });
});

describe("the test-version line", () => {
  it("is shown under the app name until launch, and absent when not given", () => {
    const { rerender } = render(<FamilyHeader note={TEXT["app.skeleton-note"]} />);
    expect(screen.getByTestId("shell-note")).toHaveTextContent(/made-up bills only/);
    rerender(<FamilyHeader />);
    expect(screen.queryByTestId("shell-note")).not.toBeInTheDocument();
  });
});

describe("FamilyFooter", () => {
  it("shows the disclaimer on every screen", () => {
    render(<FamilyFooter />);
    expect(screen.getByTestId("shell-footer-disclaimer")).toHaveTextContent(
      "Information only. Not legal, medical or financial advice.",
    );
  });

  it.each([
    ["shell-footer-not", "What this check is not", "It does not promise any outcome."],
    [
      "shell-footer-privacy",
      "Your privacy, in short",
      "Your rights: you can stop and delete everything at any time.",
    ],
  ])(
    "opens %s in a dialog without leaving, and returns focus on close",
    async (testId, title, line) => {
      render(<FamilyFooter />);
      const opener = screen.getByTestId(testId);
      opener.focus();
      fireEvent.click(opener);
      const dialog = await screen.findByRole("dialog", { name: title });
      expect(within(dialog).getByText(line)).toBeInTheDocument();
      fireEvent.keyDown(dialog, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      await waitFor(() => expect(opener).toHaveFocus());
    },
  );

  it("closes with its Close button", async () => {
    render(<FamilyFooter />);
    fireEvent.click(screen.getByTestId("shell-footer-not"));
    fireEvent.click(await screen.findByTestId("shell-dialog-close"));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("keeps focus inside an open dialog", async () => {
    render(<FamilyFooter />);
    fireEvent.click(screen.getByTestId("shell-footer-privacy"));
    const dialog = await screen.findByRole("dialog");
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
  });
});

describe("the shell's styles", () => {
  const css = readFileSync(path.resolve(__dirname, "../../../../app/globals.css"), "utf8");

  it("turns off animation for reduced motion (BR10.5)", () => {
    expect(css).toMatch(
      /@media \(prefers-reduced-motion: reduce\)[\s\S]*animation-duration: 0\.01ms/,
    );
  });

  it("keeps the primary teal apart from the finding colours (project rule)", () => {
    const value = (name: string) => new RegExp(`--${name}: (#[0-9a-f]{6});`).exec(css)?.[1];
    expect(value("primary")).toBe("#0f766e");
    const findingColours = [
      "likely",
      "worth",
      "explained",
      "likely-border",
      "worth-border",
      "explained-border",
    ].map(value);
    expect(findingColours).not.toContain(value("primary"));
    expect(findingColours).not.toContain(value("destructive"));
    expect(findingColours.every(Boolean)).toBe(true);
  });
});

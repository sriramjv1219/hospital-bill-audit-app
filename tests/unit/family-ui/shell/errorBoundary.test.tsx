/**
 * @jest-environment jsdom
 */
// family-ui code generation Step 18 (NFR7.7; security design section 15): the family error
// boundary shows the catalogue text with "Try again" and neither prints nor sends the error.
import "@testing-library/jest-dom";
import { fireEvent, render, screen } from "@testing-library/react";
import FamilyError from "@/app/(family)/error";
import { TEXT } from "@/text/catalogue";

const CANARY = "Synthetic Canary Hospital, bill 4471";

describe("app/(family)/error.tsx", () => {
  it("shows the catalogue text as an alert, never the error's message", () => {
    render(<FamilyError error={new Error(CANARY)} retry={jest.fn()} />);
    expect(screen.getByRole("alert")).toHaveTextContent(TEXT["family.common.something-wrong"]);
    expect(document.body.textContent).not.toContain(CANARY);
  });

  it("retries the segment on 'Try again'", () => {
    const retry = jest.fn();
    render(<FamilyError error={new Error("x")} retry={retry} />);
    fireEvent.click(screen.getByRole("button", { name: TEXT["family.common.try-again"] }));
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("prints nothing to the console and sends nothing", () => {
    const logs = ["log", "info", "warn", "error", "debug"].map((m) =>
      jest.spyOn(console, m as "log").mockImplementation(() => undefined),
    );
    const fetchCalls = jest.fn();
    globalThis.fetch = fetchCalls as unknown as typeof fetch;
    render(
      <FamilyError error={Object.assign(new Error(CANARY), { digest: "d1" })} retry={jest.fn()} />,
    );
    for (const spy of logs) expect(spy).not.toHaveBeenCalled();
    expect(fetchCalls).not.toHaveBeenCalled();
    jest.restoreAllMocks();
  });

  it("handles a thrown value that is not an Error", () => {
    render(<FamilyError error={CANARY} retry={jest.fn()} />);
    expect(screen.getByTestId("family-error")).toBeInTheDocument();
    expect(document.body.textContent).not.toContain(CANARY);
  });
});

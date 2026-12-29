/**
 * @jest-environment jsdom
 */
// family-ui code generation Step 4 (CN-FU9; NFR7.3; security design section 3): the shared nonce
// provider sets the page's nonce once and draws nothing.
import "@testing-library/jest-dom";
import { existsSync } from "node:fs";
import path from "node:path";
import { render } from "@testing-library/react";
import { NonceProvider } from "@/components/security/NonceProvider";

const setNonce = jest.fn();
jest.mock("get-nonce", () => ({ setNonce: (n: string) => setNonce(n) }));

const NONCE = "AAAAAAAAAAAAAAAAAAAAAA==";
const OTHER = "BBBBBBBBBBBBBBBBBBBBBB==";

beforeEach(() => setNonce.mockClear());

describe("NonceProvider", () => {
  it("gives the nonce to get-nonce once", () => {
    render(<NonceProvider nonce={NONCE} />);
    expect(setNonce).toHaveBeenCalledTimes(1);
    expect(setNonce).toHaveBeenCalledWith(NONCE);
  });

  it("draws nothing", () => {
    const { container } = render(<NonceProvider nonce={NONCE} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("ignores an absent or empty nonce", () => {
    render(<NonceProvider nonce={undefined} />);
    render(<NonceProvider nonce="" />);
    expect(setNonce).not.toHaveBeenCalled();
  });

  it("does not set the nonce again on a second render, even with another value", () => {
    const { rerender } = render(<NonceProvider nonce={NONCE} />);
    rerender(<NonceProvider nonce={NONCE} />);
    rerender(<NonceProvider nonce={OTHER} />);
    expect(setNonce).toHaveBeenCalledTimes(1);
    expect(setNonce).toHaveBeenCalledWith(NONCE);
  });

  it("sets the nonce on the first render that has one", () => {
    const { rerender } = render(<NonceProvider nonce={undefined} />);
    expect(setNonce).not.toHaveBeenCalled();
    rerender(<NonceProvider nonce={NONCE} />);
    expect(setNonce).toHaveBeenCalledWith(NONCE);
  });

  it("leaves nothing at the old internal-ui path", () => {
    expect(existsSync(path.join(process.cwd(), "units/internal-ui/shell/NonceProvider.tsx"))).toBe(
      false,
    );
  });
});

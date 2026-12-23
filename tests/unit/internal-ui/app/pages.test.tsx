/**
 * @jest-environment jsdom
 */
// internal-ui code-generation Steps 12, 14 and 18: the server parts of the internal layout, sign-in,
// Not found and Home, called directly with the Next.js request functions faked. The real request
// path (nonce, per-request rendering) is covered by Playwright.
import "@testing-library/jest-dom";
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { t } from "@/text/catalogue";

const connection = jest.fn(async () => undefined);
const headerValues = new Headers();
const guardPage = jest.fn();
const setNonce = jest.fn();
jest.mock("next/server", () => ({ connection: () => connection() }));
jest.mock("next/headers", () => ({ headers: async () => headerValues }));
jest.mock("@/units/internal-ui/access/guardPage", () => ({
  guardPage: (...args: unknown[]) => guardPage(...args),
}));
jest.mock("get-nonce", () => ({ setNonce: (n: string) => setNonce(n) }));
jest.mock("next/link", () => ({
  __esModule: true,
  default: ({ href, children }: { href: string; children: ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));

describe("internal layout", () => {
  it("waits for the request, passes the proxy's nonce on and draws its pages", async () => {
    const { default: InternalLayout, instant } = await import("@/app/internal/layout");
    headerValues.set("x-nonce", "AAAAAAAAAAAAAAAAAAAAAA==");
    render(await InternalLayout({ children: <p>Page</p> }));
    expect(instant).toBe(false);
    expect(connection).toHaveBeenCalled();
    expect(setNonce).toHaveBeenCalledWith("AAAAAAAAAAAAAAAAAAAAAA==");
    expect(screen.getByText("Page")).toBeInTheDocument();
  });

  it("draws without a nonce when none was set", async () => {
    const { default: InternalLayout } = await import("@/app/internal/layout");
    headerValues.delete("x-nonce");
    setNonce.mockClear();
    render(await InternalLayout({ children: <p>Bare</p> }));
    expect(setNonce).not.toHaveBeenCalled();
  });
});

describe("sign-in page", () => {
  it("reads returnTo and reason from the address", async () => {
    const { default: SignInPage } = await import("@/app/internal/sign-in/page");
    render(
      await SignInPage({
        searchParams: Promise.resolve({ returnTo: ["/internal/support", "/x"], reason: "failed" }),
      }),
    );
    expect(screen.getByRole("link", { name: t("internal.sign-in.button") })).toHaveAttribute(
      "href",
      "/internal/api/auth/sign-in?returnTo=%2Finternal%2Fsupport",
    );
    expect(screen.getByRole("alert")).toHaveTextContent(t("internal.sign-in.failed"));
  });

  it.each([
    ["failed", "internal.sign-in.failed"],
    ["second-step", "internal.sign-in.second-step"],
  ] as const)("draws the text of reason=%s (CN-IU11)", async (reason, key) => {
    const { default: SignInPage } = await import("@/app/internal/sign-in/page");
    render(await SignInPage({ searchParams: Promise.resolve({ reason }) }));
    expect(screen.getByTestId("sign-in")).toHaveTextContent(t(key));
    expect(
      screen.getAllByRole("alert").filter((a) => a.closest("[data-testid=sign-in]")),
    ).toHaveLength(1);
  });

  it("draws the generic text for an unknown reason and never the value itself", async () => {
    const { default: SignInPage } = await import("@/app/internal/sign-in/page");
    const value = "<b>synthetic-person@example.test</b>";
    const { container } = render(
      await SignInPage({ searchParams: Promise.resolve({ reason: value }) }),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(t("internal.sign-in.failed"));
    expect(container.textContent).not.toContain("synthetic-person");
    expect(container.innerHTML).not.toContain("<b>");
  });

  it("draws no alert without a reason, and ignores the old failed field", async () => {
    const { default: SignInPage } = await import("@/app/internal/sign-in/page");
    render(await SignInPage({ searchParams: Promise.resolve({ failed: "1" }) }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("starts at Home with no returnTo", async () => {
    const { default: SignInPage } = await import("@/app/internal/sign-in/page");
    render(await SignInPage({ searchParams: Promise.resolve({}) }));
    expect(screen.getByRole("link", { name: t("internal.sign-in.button") })).toHaveAttribute(
      "href",
      "/internal/api/auth/sign-in?returnTo=%2Finternal",
    );
  });
});

describe("not found", () => {
  it("draws Not found with no navigation", async () => {
    const { default: InternalNotFound } = await import("@/app/internal/not-found");
    render(<InternalNotFound />);
    expect(screen.getByTestId("not-found")).toBeInTheDocument();
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
  });
});

describe("Home page", () => {
  it("guards Home and draws it for the staff member", async () => {
    const { default: HomePage } = await import("@/app/internal/(tools)/page");
    guardPage.mockResolvedValue({
      kind: "allowed",
      staff: { displayName: "Synthetic Support", roles: ["support"] },
    });
    render(await HomePage());
    expect(guardPage).toHaveBeenCalledWith("/internal");
    expect(screen.getByTestId("home")).toBeInTheDocument();
    expect(screen.getByText("Synthetic Support")).toBeInTheDocument();
  });

  it("draws the fail-closed page when the guard cannot check", async () => {
    const { default: HomePage } = await import("@/app/internal/(tools)/page");
    guardPage.mockResolvedValue({ kind: "unavailable" });
    render(await HomePage());
    expect(screen.getByTestId("guard-failed")).toBeInTheDocument();
    expect(screen.queryByTestId("home")).not.toBeInTheDocument();
  });
});

describe("family layout", () => {
  it("keeps the family header and main column", async () => {
    const { default: FamilyLayout } = await import("@/app/(family)/layout");
    render(<FamilyLayout>{<p>Upload</p>}</FamilyLayout>);
    expect(screen.getByText(t("app.title"))).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveTextContent("Upload");
  });
});

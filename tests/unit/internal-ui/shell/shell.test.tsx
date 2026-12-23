/**
 * @jest-environment jsdom
 */
// internal-ui code-generation Steps 14, 17 and 18 (W1, W2; BR1.1 to BR1.6): the shell, the area
// navigation by role, links that choose prefetch, sign-in and sign-out, the fallback pages and Home.
import "@testing-library/jest-dom";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import type { ApiClient, CallResult } from "@/units/internal-ui/api/ApiClient";
import { HOME_PAGE, INTERNAL_PAGE_ROLES } from "@/units/internal-ui/access/pageRoles";
import { HomeView } from "@/units/internal-ui/home/HomeView";
import { AreaNav } from "@/units/internal-ui/shell/AreaNav";
import { GuardedPage } from "@/units/internal-ui/shell/GuardedPage";
import { GuardFailedPage } from "@/units/internal-ui/shell/GuardFailedPage";
import { InternalLink } from "@/units/internal-ui/shell/InternalLink";
import { InternalShell } from "@/units/internal-ui/shell/InternalShell";
import { NAV_AREAS, visibleAreas } from "@/units/internal-ui/shell/navItems";
import { NoAccessPage } from "@/units/internal-ui/shell/NoAccessPage";
import { NonceProvider } from "@/units/internal-ui/shell/NonceProvider";
import { NotFoundView } from "@/units/internal-ui/shell/NotFoundView";
import { SignInView, signInProblemOf, signInStart } from "@/units/internal-ui/shell/SignInView";
import { endSessionAddress, SignOutButton } from "@/units/internal-ui/shell/SignOutButton";
import { MAIN_ID, SkipLink } from "@/units/internal-ui/shell/SkipLink";
import { t } from "@/text/catalogue";

jest.mock("next/link", () => ({
  __esModule: true,
  default: ({
    href,
    prefetch,
    children,
    ...rest
  }: {
    href: string;
    prefetch: boolean;
    children: ReactNode;
  }) => (
    <a href={href} data-prefetch={String(prefetch)} {...rest}>
      {children}
    </a>
  ),
}));
const setNonce = jest.fn();
jest.mock("get-nonce", () => ({ setNonce: (n: string) => setNonce(n) }));

const NONE_BUILT = new Set<string>();
const staff = {
  staffId: "stf_AAAAAAAAAAAAAAAAAAAAAA",
  displayName: "Synthetic Ops",
  roles: ["ops"] as const,
};

describe("navItems", () => {
  it("lists only pages of INTERNAL_PAGE_ROLES without path values", () => {
    for (const item of NAV_AREAS.flatMap((a) => a.items)) {
      expect(INTERNAL_PAGE_ROLES[item.path]).toBeDefined();
      expect(item.path).not.toMatch(/\{/);
    }
  });

  it("never prefetches a test-set or quality link", () => {
    for (const item of NAV_AREAS.flatMap((a) => a.items)) {
      if (/\/internal\/(test-set|quality)\//.test(item.path)) expect(item.prefetch).toBe(false);
    }
  });

  it("shows each role only the pages its row allows", () => {
    const support = visibleAreas(["support"], NONE_BUILT);
    expect(support.map((a) => a.area)).toEqual(["internal.area.support"]);
    const admin = visibleAreas(["domain-admin"], NONE_BUILT).flatMap((a) =>
      a.items.map((i) => i.path),
    );
    expect(admin).toContain("/internal/rules/catalogue");
    expect(admin).not.toContain("/internal/admin/accounts");
    const ops = visibleAreas(["ops"], NONE_BUILT).flatMap((a) => a.items.map((i) => i.path));
    expect(ops).not.toContain("/internal/rules/catalogue");
    expect(ops).toContain("/internal/admin/accounts");
  });

  it("shows every built page and hides one passed as not built", () => {
    const shown = visibleAreas(["ops", "domain-admin", "support"]).flatMap((a) =>
      a.items.map((i) => i.path),
    );
    expect(shown).toContain("/internal/rules/checks");
    expect(shown).toContain("/internal/test-set/coverage");
    expect(shown).toContain("/internal/quality/dashboard");
    expect(shown).toContain("/internal/admin/accounts");
    expect(shown).toContain("/internal/support");
    const hidden = visibleAreas(["ops"], new Set(["/internal/admin/accounts"])).flatMap((a) =>
      a.items.map((i) => i.path),
    );
    expect(hidden).not.toContain("/internal/admin/accounts");
  });
});

describe("InternalLink", () => {
  it("passes its prefetch choice and marks the current page", () => {
    render(
      <>
        <InternalLink href="/internal/test-set/bills" prefetch={false} current>
          Bills
        </InternalLink>
        <InternalLink href="/internal/rules/checks" prefetch>
          Checks
        </InternalLink>
      </>,
    );
    expect(screen.getByRole("link", { name: "Bills" })).toHaveAttribute("data-prefetch", "false");
    expect(screen.getByRole("link", { name: "Bills" })).toHaveAttribute("aria-current", "page");
    expect(screen.getByRole("link", { name: "Checks" })).toHaveAttribute("data-prefetch", "true");
    expect(screen.getByRole("link", { name: "Checks" })).not.toHaveAttribute("aria-current");
  });

  it("refuses a link outside /internal", () => {
    jest.spyOn(console, "error").mockImplementation(() => undefined);
    expect(() =>
      render(
        <InternalLink href="https://example.test" prefetch>
          Out
        </InternalLink>,
      ),
    ).toThrow("/internal");
    jest.restoreAllMocks();
  });
});

describe("AreaNav", () => {
  it("is a named navigation of the role's areas", () => {
    render(<AreaNav roles={["support"]} notBuilt={NONE_BUILT} currentPath="/internal/support" />);
    const nav = screen.getByRole("navigation", { name: t("internal.nav-label") });
    expect(within(nav).getByRole("link", { name: t("internal.page.support") })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(within(nav).getAllByRole("link")).toHaveLength(1);
  });

  it("draws nothing when no page is open to the role", () => {
    const { container } = render(
      <AreaNav roles={["support"]} notBuilt={new Set(["/internal/support"])} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it("draws only the support page for support (S3)", () => {
    render(<AreaNav roles={["support"]} />);
    const nav = screen.getByRole("navigation", { name: t("internal.nav-label") });
    expect(within(nav).getAllByRole("link")).toHaveLength(1);
    expect(within(nav).getByRole("link", { name: t("internal.page.support") })).toHaveAttribute(
      "href",
      "/internal/support",
    );
  });

  it("draws the built rule pages for ops", () => {
    render(<AreaNav roles={["ops"]} />);
    const nav = screen.getByRole("navigation", { name: t("internal.nav-label") });
    expect(
      within(nav).getByRole("link", { name: t("internal.page.rules-checks") }),
    ).toBeInTheDocument();
    expect(
      within(nav).queryByRole("link", { name: t("internal.page.rules-catalogue") }),
    ).toBeNull();
  });
});

describe("InternalShell", () => {
  it("draws the skip link first, the staff name, Sign out and a focusable main", () => {
    render(
      <InternalShell staff={staff} currentPath={HOME_PAGE}>
        <p>Content</p>
      </InternalShell>,
    );
    const links = screen.getAllByRole("link");
    expect(links[0]).toHaveTextContent(t("internal.skip-link"));
    expect(links[0]).toHaveAttribute("href", `#${MAIN_ID}`);
    expect(screen.getByText("Synthetic Ops")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: t("internal.sign-out") })).toBeInTheDocument();
    const main = screen.getByRole("main");
    expect(main).toHaveAttribute("id", MAIN_ID);
    expect(main).toHaveAttribute("tabindex", "-1");
    expect(within(main).getByText("Content")).toBeInTheDocument();
  });

  it("draws no navigation and no Sign out without a staff member", () => {
    render(
      <InternalShell>
        <p>Signed out</p>
      </InternalShell>,
    );
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: t("internal.sign-out") })).not.toBeInTheDocument();
  });

  it("has a skip link part of its own", () => {
    render(<SkipLink />);
    expect(screen.getByRole("link")).toHaveClass("sr-only");
  });
});

describe("GuardedPage", () => {
  it("draws the page's content for an allowed staff member", () => {
    render(
      <GuardedPage decision={{ kind: "allowed", staff }} currentPath={HOME_PAGE}>
        {(s) => <p>Hello {s.displayName}</p>}
      </GuardedPage>,
    );
    expect(screen.getByText("Hello Synthetic Ops")).toBeInTheDocument();
  });

  it("draws the fail-closed page with no navigation and no data", () => {
    const content = jest.fn();
    render(
      <GuardedPage decision={{ kind: "unavailable" }} currentPath={HOME_PAGE}>
        {content}
      </GuardedPage>,
    );
    expect(screen.getByTestId("guard-failed")).toBeInTheDocument();
    expect(screen.queryByRole("navigation")).not.toBeInTheDocument();
    expect(content).not.toHaveBeenCalled();
  });

  it("draws No access, with or without the staff member, and no data", () => {
    const content = jest.fn();
    const { rerender } = render(
      <GuardedPage decision={{ kind: "no-access", staff }} currentPath="/internal/x">
        {content}
      </GuardedPage>,
    );
    expect(screen.getByTestId("no-access")).toBeInTheDocument();
    expect(screen.getByText("Synthetic Ops")).toBeInTheDocument();
    rerender(
      <GuardedPage decision={{ kind: "no-access" }} currentPath="/internal/x">
        {content}
      </GuardedPage>,
    );
    expect(screen.queryByText("Synthetic Ops")).not.toBeInTheDocument();
    expect(content).not.toHaveBeenCalled();
  });
});

describe("fallback pages", () => {
  it("GuardFailedPage says why and reloads on Try again", () => {
    const reload = jest.fn();
    render(<GuardFailedPage reload={reload} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      t("internal.guard-failed.heading"),
    );
    expect(screen.getByRole("alert")).toHaveTextContent(t("internal.guard-failed.body"));
    fireEvent.click(screen.getByRole("button", { name: t("internal.try-again") }));
    expect(reload).toHaveBeenCalled();
  });

  it("NoAccessPage and NotFoundView link back home", () => {
    render(
      <>
        <NoAccessPage />
        <NotFoundView />
      </>,
    );
    expect(screen.getByText(t("internal.no-access.body"))).toBeInTheDocument();
    expect(screen.getByText(t("internal.not-found.body"))).toBeInTheDocument();
    for (const link of screen.getAllByRole("link", { name: t("internal.back-home") })) {
      expect(link).toHaveAttribute("href", HOME_PAGE);
    }
  });
});

describe("SignInView", () => {
  it("reads the failure kind from the address", () => {
    expect(signInProblemOf(undefined)).toBeUndefined();
    expect(signInProblemOf("")).toBeUndefined();
    expect(signInProblemOf("second-step")).toBe("second-step");
    expect(signInProblemOf(["second-step", "x"])).toBe("second-step");
    expect(signInProblemOf("failed")).toBe("failed");
    expect(signInProblemOf("anything")).toBe("failed");
    expect(signInProblemOf("SECOND-STEP")).toBe("failed");
  });

  it("starts sign-in with a checked returnTo", () => {
    expect(signInStart("/internal/rules/checks")).toBe(
      "/internal/api/auth/sign-in?returnTo=%2Finternal%2Frules%2Fchecks",
    );
    expect(signInStart("https://attacker.example")).toBe(
      "/internal/api/auth/sign-in?returnTo=%2Finternal",
    );
    expect(signInStart(undefined)).toBe("/internal/api/auth/sign-in?returnTo=%2Finternal");
  });

  it("draws the heading, one sign-in link and the logging line", () => {
    render(<SignInView returnTo="/internal" problem={undefined} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(
      t("internal.sign-in.heading"),
    );
    expect(screen.getByRole("link", { name: t("internal.sign-in.button") })).toHaveAttribute(
      "href",
      "/internal/api/auth/sign-in?returnTo=%2Finternal",
    );
    expect(screen.getByText(t("internal.sign-in.logged"))).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows the generic failure and the second-step text", () => {
    const { rerender } = render(<SignInView returnTo={undefined} problem="failed" />);
    expect(screen.getByRole("alert")).toHaveTextContent(t("internal.sign-in.failed"));
    rerender(<SignInView returnTo={undefined} problem="second-step" />);
    expect(screen.getByRole("alert")).toHaveTextContent(t("internal.sign-in.second-step"));
  });
});

describe("SignOutButton", () => {
  const answering = (answer: CallResult) => {
    const call = jest.fn().mockResolvedValue(answer);
    return { client: { call } as unknown as ApiClient, call };
  };

  it("follows the provider's end-session link after sign-out", async () => {
    const { client, call } = answering({
      ok: true,
      status: 204,
      data: undefined,
      headers: new Headers({ Link: '<https://idp.example/logout?x=1>; rel="end-session"' }),
    });
    const go = jest.fn();
    render(<SignOutButton client={client} go={go} />);
    fireEvent.click(screen.getByRole("button", { name: t("internal.sign-out") }));
    expect(screen.getByRole("button", { name: t("internal.signing-out") })).toBeDisabled();
    await waitFor(() => expect(go).toHaveBeenCalledWith("https://idp.example/logout?x=1"));
    expect(call).toHaveBeenCalledWith("POST /auth/sign-out");
  });

  it("opens sign-in on any other answer", async () => {
    const { client } = answering({ ok: false, status: 503, code: "X", kind: "unavailable" });
    const go = jest.fn();
    render(<SignOutButton client={client} go={go} />);
    fireEvent.click(screen.getByRole("button"));
    await waitFor(() => expect(go).toHaveBeenCalledWith("/internal/sign-in"));
  });

  it("takes only an https or local end-session address", () => {
    expect(endSessionAddress(null)).toBeUndefined();
    expect(endSessionAddress('<http://idp.example/x>; rel="end-session"')).toBeUndefined();
    expect(endSessionAddress('<http://127.0.0.1:3101/end>; rel="end-session"')).toBe(
      "http://127.0.0.1:3101/end",
    );
    expect(endSessionAddress('<javascript:alert(1)>; rel="end-session"')).toBeUndefined();
    expect(endSessionAddress('<not a url>; rel="end-session"')).toBeUndefined();
    expect(endSessionAddress('<https://idp.example/x>; rel="next"')).toBeUndefined();
  });
});

describe("NonceProvider", () => {
  it("gives the nonce to get-nonce and draws nothing", () => {
    setNonce.mockClear();
    const { container } = render(<NonceProvider nonce="AAAAAAAAAAAAAAAAAAAAAA==" />);
    expect(setNonce).toHaveBeenCalledWith("AAAAAAAAAAAAAAAAAAAAAA==");
    expect(container).toBeEmptyDOMElement();
    render(<NonceProvider nonce={undefined} />);
    expect(setNonce).toHaveBeenCalledTimes(1);
  });
});

describe("HomeView", () => {
  it("links by role, and test-set links never prefetch", () => {
    render(<HomeView roles={["ops"]} notBuilt={NONE_BUILT} />);
    expect(screen.getByRole("heading", { level: 1 })).toHaveTextContent(t("internal.home.heading"));
    const bills = screen.getByRole("link", { name: t("internal.page.test-set-bills") });
    expect(bills).toHaveAttribute("data-prefetch", "false");
    expect(screen.queryByRole("link", { name: t("internal.page.rules-catalogue") })).toBeNull();
    expect(screen.getByRole("region", { name: t("internal.area.admin") })).toBeInTheDocument();
  });

  it("shows only the intro while no page is built", () => {
    render(<HomeView roles={["support"]} notBuilt={new Set(["/internal/support"])} />);
    expect(screen.getByText(t("internal.home.intro"))).toBeInTheDocument();
    expect(screen.queryAllByRole("link")).toHaveLength(0);
  });
});

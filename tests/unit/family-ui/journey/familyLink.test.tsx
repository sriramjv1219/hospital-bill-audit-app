/**
 * @jest-environment jsdom
 */
// family-ui code generation Steps 15 and 16 (BR2.3; NFR8.2): links to the addresses that show bill
// data are never prefetched; only / and /consent are.
import "@testing-library/jest-dom";
import { render, screen } from "@testing-library/react";
import { FamilyLink } from "@/units/family-ui/journey/FamilyLink";
import {
  FAMILY_ADDRESSES,
  familyGo,
  mayPrefetch,
  type FamilyAddress,
} from "@/units/family-ui/journey/familyGo";

const linkProps: Record<string, unknown>[] = [];
jest.mock("next/link", () => ({
  __esModule: true,
  default: (props: Record<string, unknown>) => {
    linkProps.push(props);
    const {
      href,
      prefetch: _prefetch,
      children,
      ...rest
    } = props as {
      href: string;
      prefetch?: unknown;
      children?: React.ReactNode;
    };
    void _prefetch;
    return (
      <a href={href} {...(rest as Record<string, string>)}>
        {children}
      </a>
    );
  },
}));

beforeEach(() => {
  linkProps.length = 0;
});

const BILL_DATA: FamilyAddress[] = [
  "/upload",
  "/progress",
  "/confirm",
  "/report",
  "/report/lines",
  "/report/desk-summary",
  "/report/letters",
  "/finish",
];

describe("FamilyLink", () => {
  it.each(BILL_DATA.map((a) => [a]))("never prefetches %s", (href) => {
    render(<FamilyLink href={href}>Go</FamilyLink>);
    expect(linkProps[0]).toMatchObject({ href, prefetch: false });
    expect(mayPrefetch(href)).toBe(false);
  });

  it.each([["/"], ["/consent"]] as const)("keeps the default prefetch for %s", (href) => {
    render(<FamilyLink href={href}>Go</FamilyLink>);
    expect(linkProps[0]).toMatchObject({ href, prefetch: "auto" });
    expect(mayPrefetch(href)).toBe(true);
  });

  it("passes the anchor's own props through", () => {
    render(
      <FamilyLink href="/report/lines" data-testid="report-fix-a-line" className="link">
        Fix a line
      </FamilyLink>,
    );
    expect(screen.getByTestId("report-fix-a-line")).toHaveAttribute("href", "/report/lines");
    expect(screen.getByTestId("report-fix-a-line")).toHaveClass("link");
  });

  it("lists the ten family addresses, none with an ID or a query (NFR8.3)", () => {
    expect(FAMILY_ADDRESSES).toHaveLength(10);
    for (const a of FAMILY_ADDRESSES) expect(a).toMatch(/^\/[a-z/-]*$/);
    expect([...FAMILY_ADDRESSES].filter((a) => !mayPrefetch(a))).toEqual(BILL_DATA);
  });
});

describe("familyGo", () => {
  it("pushes a move and replaces for a guard", () => {
    const router = { push: jest.fn(), replace: jest.fn() };
    familyGo(router, "/report");
    familyGo(router, "/", { replace: true });
    expect(router.push).toHaveBeenCalledWith("/report");
    expect(router.replace).toHaveBeenCalledWith("/");
  });
});

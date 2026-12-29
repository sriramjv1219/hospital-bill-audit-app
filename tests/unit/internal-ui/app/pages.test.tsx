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
const notFound = jest.fn(() => {
  throw new Error("NEXT_NOT_FOUND");
});
jest.mock("next/navigation", () => ({
  notFound: () => notFound(),
  usePathname: () => "/upload",
}));
// The Group 2 pages read through the tab's client; here every read waits, so only the page frame
// is drawn. Each page's own reads are tested in its unit test.
jest.mock("@/units/internal-ui/api/ApiClient", () => {
  const actual = jest.requireActual("@/units/internal-ui/api/ApiClient");
  const waiting = { call: () => new Promise(() => undefined) };
  return { ...actual, tabClient: () => waiting };
});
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

describe("catch-all internal page", () => {
  it("answers the internal Not found for /internal/x/y", async () => {
    const { default: MissingInternalPage } = await import("@/app/internal/[...missing]/page");
    expect(() => MissingInternalPage()).toThrow("NEXT_NOT_FOUND");
    expect(notFound).toHaveBeenCalledTimes(1);
    expect(guardPage).not.toHaveBeenCalledWith(expect.stringContaining("/internal/x"));
  });
});

describe("Group 2 pages", () => {
  const staff = {
    displayName: "Synthetic Admin",
    roles: ["ops", "domain-admin"],
    staffId: "stf_SyntheticFounderOwn002",
  };
  const CHANGE = "chg_DDDDDDDDDDDDDDDDDDDDDD";
  const cases: [
    string,
    () => Promise<{ default: (props: never) => Promise<ReactNode> }>,
    string,
    Record<string, string> | undefined,
    string,
  ][] = [
    [
      "checks",
      () => import("@/app/internal/(tools)/rules/checks/page"),
      "/internal/rules/checks",
      undefined,
      "check-list",
    ],
    [
      "check",
      () => import("@/app/internal/(tools)/rules/checks/[checkId]/page"),
      "/internal/rules/checks/{checkId}",
      { checkId: "chk_los-01" },
      "check-page",
    ],
    [
      "catalogue",
      () => import("@/app/internal/(tools)/rules/catalogue/page"),
      "/internal/rules/catalogue",
      undefined,
      "catalogue",
    ],
    [
      "labelling",
      () => import("@/app/internal/(tools)/rules/labelling-settings/page"),
      "/internal/rules/labelling-settings",
      undefined,
      "load-state-loading",
    ],
    [
      "changes",
      () => import("@/app/internal/(tools)/rules/changes/page"),
      "/internal/rules/changes",
      undefined,
      "change-list",
    ],
    [
      "change",
      () => import("@/app/internal/(tools)/rules/changes/[changeId]/page"),
      "/internal/rules/changes/{changeId}",
      { changeId: CHANGE },
      "change-page",
    ],
    [
      "overdue",
      () => import("@/app/internal/(tools)/rules/overdue/page"),
      "/internal/rules/overdue",
      undefined,
      "overdue",
    ],
    [
      "tools",
      () => import("@/app/internal/(tools)/rules/tools/page"),
      "/internal/rules/tools",
      undefined,
      "rule-tools",
    ],
    [
      "runs",
      () => import("@/app/internal/(tools)/quality/runs/page"),
      "/internal/quality/runs",
      undefined,
      "run-list",
    ],
    [
      "promotions",
      () => import("@/app/internal/(tools)/quality/promotions/page"),
      "/internal/quality/promotions",
      undefined,
      "promotion-list",
    ],
    [
      "promote",
      () => import("@/app/internal/(tools)/quality/promote/[checkId]/page"),
      "/internal/quality/promote/{checkId}",
      { checkId: "chk_los-01" },
      "promote-page",
    ],
  ];

  it.each(cases)(
    "guards the %s page and draws it",
    async (_name, load, pattern, params, testId) => {
      guardPage.mockReset();
      guardPage.mockResolvedValue({ kind: "allowed", staff });
      const { default: Page } = await load();
      const props = (params ? { params: Promise.resolve(params) } : {}) as never;
      render(await Page(props));
      if (params) expect(guardPage).toHaveBeenCalledWith(pattern, params);
      else expect(guardPage).toHaveBeenCalledWith(pattern);
      expect(screen.getByTestId(testId)).toBeInTheDocument();
    },
  );

  it("opens the reference list named in the address, or the first", async () => {
    guardPage.mockResolvedValue({ kind: "allowed", staff });
    const { default: Page } = await import("@/app/internal/(tools)/rules/reference-items/page");
    const { unmount } = render(await Page({ searchParams: Promise.resolve({ list: "gst-rate" }) }));
    expect(guardPage).toHaveBeenCalledWith("/internal/rules/reference-items");
    expect(screen.getByLabelText("Reference list")).toHaveValue("gst-rate");
    unmount();
    render(await Page({ searchParams: Promise.resolve({ list: "../../etc" }) }));
    expect(screen.getByLabelText("Reference list")).toHaveValue("nppa-ceiling");
  });

  it("draws No access instead of the page", async () => {
    guardPage.mockResolvedValue({ kind: "no-access", staff: { ...staff, roles: ["support"] } });
    const { default: Page } = await import("@/app/internal/(tools)/rules/tools/page");
    render(await Page());
    expect(screen.queryByTestId("rule-tools")).not.toBeInTheDocument();
  });
});

describe("Group 3 test-set pages", () => {
  const staff = {
    displayName: "Synthetic Admin",
    roles: ["ops", "domain-admin"],
    staffId: "stf_SyntheticFounderOwn002",
  };
  const BILL = { testBillId: "tbl_EEEEEEEEEEEEEEEEEEEEEE" };
  const cases: [
    string,
    () => Promise<{ default: (props: never) => Promise<ReactNode> }>,
    string,
    Record<string, string> | undefined,
    string,
  ][] = [
    [
      "bills",
      () => import("@/app/internal/(tools)/test-set/bills/page"),
      "/internal/test-set/bills",
      undefined,
      "test-bill-list",
    ],
    [
      "labelling",
      () => import("@/app/internal/(tools)/test-set/labelling/page"),
      "/internal/test-set/labelling",
      undefined,
      "labelling-queue",
    ],
    [
      "new bill",
      () => import("@/app/internal/(tools)/test-set/bills/new/page"),
      "/internal/test-set/bills/new",
      undefined,
      "add-bill-page",
    ],
    [
      "bill",
      () => import("@/app/internal/(tools)/test-set/bills/[testBillId]/page"),
      "/internal/test-set/bills/{testBillId}",
      BILL,
      "test-bill-page",
    ],
    [
      "identifier check",
      () => import("@/app/internal/(tools)/test-set/bills/[testBillId]/identifier-check/page"),
      "/internal/test-set/bills/{testBillId}/identifier-check",
      BILL,
      "identifier-check-page",
    ],
    [
      "label",
      () => import("@/app/internal/(tools)/test-set/bills/[testBillId]/label/page"),
      "/internal/test-set/bills/{testBillId}/label",
      BILL,
      "label-page",
    ],
    [
      "reconcile",
      () => import("@/app/internal/(tools)/test-set/bills/[testBillId]/reconcile/page"),
      "/internal/test-set/bills/{testBillId}/reconcile",
      BILL,
      "reconcile-page",
    ],
    [
      "withdraw",
      () => import("@/app/internal/(tools)/test-set/bills/[testBillId]/withdraw/page"),
      "/internal/test-set/bills/{testBillId}/withdraw",
      BILL,
      "withdraw-page",
    ],
    [
      "withdrawals",
      () => import("@/app/internal/(tools)/test-set/withdrawals/page"),
      "/internal/test-set/withdrawals",
      undefined,
      "withdraw-by-code",
    ],
    [
      "quarantine",
      () => import("@/app/internal/(tools)/test-set/quarantine/page"),
      "/internal/test-set/quarantine",
      undefined,
      "quarantine-list",
    ],
    // The named exemption of the per-page browser checks (no quarantined bill exists end to end).
    [
      "redaction",
      () => import("@/app/internal/(tools)/test-set/quarantine/[testBillId]/page"),
      "/internal/test-set/quarantine/{testBillId}",
      BILL,
      "redaction-page",
    ],
    [
      "coverage",
      () => import("@/app/internal/(tools)/test-set/coverage/page"),
      "/internal/test-set/coverage",
      undefined,
      "coverage-page",
    ],
  ];

  it.each(cases)(
    "guards the %s page and draws it",
    async (_name, load, pattern, params, testId) => {
      guardPage.mockReset();
      guardPage.mockResolvedValue({ kind: "allowed", staff });
      const { default: Page } = await load();
      const props = (params ? { params: Promise.resolve(params) } : {}) as never;
      render(await Page(props));
      if (params) expect(guardPage).toHaveBeenCalledWith(pattern, params);
      else expect(guardPage).toHaveBeenCalledWith(pattern);
      expect(screen.getByTestId(testId)).toBeInTheDocument();
    },
  );

  it("shows Add a bill on the list to ops only", async () => {
    guardPage.mockResolvedValue({ kind: "allowed", staff: { ...staff, roles: ["domain-admin"] } });
    const { default: Page } = await import("@/app/internal/(tools)/test-set/bills/page");
    render(await Page());
    expect(screen.queryByRole("link", { name: t("internal.bills.add") })).not.toBeInTheDocument();
  });

  it("draws No access instead of a test-set page for support (S3)", async () => {
    guardPage.mockResolvedValue({ kind: "no-access", staff: { ...staff, roles: ["support"] } });
    const { default: Page } = await import("@/app/internal/(tools)/test-set/bills/page");
    render(await Page());
    expect(screen.queryByTestId("test-bill-list")).not.toBeInTheDocument();
  });
});

describe("Group 4 quality, admin and support pages", () => {
  const staff = {
    displayName: "Synthetic Admin",
    roles: ["ops", "domain-admin"],
    staffId: "stf_SyntheticFounderOwn002",
  };
  const RUN = { runId: "arn_EEEEEEEEEEEEEEEEEEEEEE" };
  const cases: [
    string,
    () => Promise<{ default: (props: never) => Promise<ReactNode> }>,
    string,
    Record<string, string> | undefined,
    string,
  ][] = [
    [
      "run",
      () => import("@/app/internal/(tools)/quality/runs/[runId]/page"),
      "/internal/quality/runs/{runId}",
      RUN,
      "run-page",
    ],
    [
      "dashboard",
      () => import("@/app/internal/(tools)/quality/dashboard/page"),
      "/internal/quality/dashboard",
      undefined,
      "dashboard-page",
    ],
    [
      "exports",
      () => import("@/app/internal/(tools)/quality/exports/page"),
      "/internal/quality/exports",
      undefined,
      "export-page",
    ],
    [
      "accounts",
      () => import("@/app/internal/(tools)/admin/accounts/page"),
      "/internal/admin/accounts",
      undefined,
      "accounts-page",
    ],
    [
      "access log",
      () => import("@/app/internal/(tools)/admin/access-log/page"),
      "/internal/admin/access-log",
      undefined,
      "access-log-page",
    ],
    [
      "residency",
      () => import("@/app/internal/(tools)/admin/residency/page"),
      "/internal/admin/residency",
      undefined,
      "residency-page",
    ],
    [
      "support",
      () => import("@/app/internal/(tools)/support/page"),
      "/internal/support",
      undefined,
      "support-page",
    ],
  ];

  it.each(cases)(
    "guards the %s page and draws it",
    async (_name, load, pattern, params, testId) => {
      guardPage.mockReset();
      guardPage.mockResolvedValue({ kind: "allowed", staff });
      const { default: Page } = await load();
      const props = (params ? { params: Promise.resolve(params) } : {}) as never;
      render(await Page(props));
      if (params) expect(guardPage).toHaveBeenCalledWith(pattern, params);
      else expect(guardPage).toHaveBeenCalledWith(pattern);
      expect(screen.getByTestId(testId)).toBeInTheDocument();
    },
  );

  it("draws No access instead of an admin page for support", async () => {
    guardPage.mockResolvedValue({ kind: "no-access", staff: { ...staff, roles: ["support"] } });
    const { default: Page } = await import("@/app/internal/(tools)/admin/accounts/page");
    render(await Page());
    expect(screen.queryByTestId("accounts-page")).not.toBeInTheDocument();
    expect(screen.getByTestId("no-access")).toBeInTheDocument();
  });
});

describe("family layout", () => {
  // The family layout is an async Server Component since family-ui Step 18: it awaits
  // connection() and reads the nonce, so it is awaited here like the internal pages.
  it("keeps the family header and main column", async () => {
    const { default: FamilyLayout } = await import("@/app/(family)/layout");
    render(await FamilyLayout({ children: <p>Upload</p> }));
    expect(connection).toHaveBeenCalled();
    expect(screen.getByText(t("app.title"))).toBeInTheDocument();
    expect(screen.getByRole("main")).toHaveTextContent("Upload");
  });
});

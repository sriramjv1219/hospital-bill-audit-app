// internal-ui code-generation Step 15 (W1; BR1.1 to BR1.4; NFR7.1): every answer of the page guard,
// an unknown page refused, and the Next.js glue that reads the cookie and redirects.
import type { Result } from "@/contracts/types/errors";
import type { ResolvedStaffSession } from "@/contracts/types/interfaces/units";
import { decideGuard, signInAddress } from "@/units/internal-ui/access/guardDecision";
import { HOME_PAGE, SIGN_IN_PAGE } from "@/units/internal-ui/access/pageRoles";

const jar = { get: jest.fn() };
const resolveStaffSession = jest.fn();
const redirect = jest.fn((to: string) => {
  throw new Error(`redirect:${to}`);
});
jest.mock("next/headers", () => ({ cookies: async () => jar }));
jest.mock("next/navigation", () => ({ redirect: (to: string) => redirect(to) }));
const order: string[] = [];
jest.mock("next/server", () => ({
  connection: async () => {
    order.push("connection");
  },
}));
jest.mock("@/contracts/standins/container", () => ({
  getContainer: () => ({ rulesAccess: { resolveStaffSession } }),
}));

const session = (roles: ResolvedStaffSession["roles"]): Result<ResolvedStaffSession> => ({
  ok: true,
  value: {
    staffId: "stf_AAAAAAAAAAAAAAAAAAAAAA",
    staffSessionId: "sts_AAAAAAAAAAAAAAAAAAAAAA",
    displayName: "Synthetic Ops",
    roles,
  } as ResolvedStaffSession,
});
const refused = (code: string) => ({ ok: false, error: { code } }) as Result<ResolvedStaffSession>;

const CHECKS = "/internal/rules/checks/{checkId}";

describe("decideGuard", () => {
  it("allows a staff member with a role of the page", async () => {
    const resolve = jest.fn().mockResolvedValue(session(["ops"]));
    const answer = await decideGuard({
      pattern: CHECKS,
      values: { checkId: "LOS-01" },
      staffCookie: "cookie",
      resolve,
    });
    expect(answer).toEqual({
      kind: "allowed",
      staff: {
        staffId: "stf_AAAAAAAAAAAAAAAAAAAAAA",
        displayName: "Synthetic Ops",
        roles: ["ops"],
      },
    });
    expect(resolve).toHaveBeenCalledWith({ staffCookie: "cookie" });
  });

  it("answers no access, with the staff member, when no role is in common", async () => {
    const answer = await decideGuard({
      pattern: "/internal/admin/accounts",
      staffCookie: "c",
      resolve: async () => session(["support"]),
    });
    expect(answer).toMatchObject({ kind: "no-access", staff: { roles: ["support"] } });
  });

  it("refuses an unknown page and the sign-in page without reading the session", async () => {
    const resolve = jest.fn();
    for (const pattern of ["/internal/nope", SIGN_IN_PAGE]) {
      expect(await decideGuard({ pattern, staffCookie: "c", resolve })).toEqual({
        kind: "no-access",
      });
    }
    expect(resolve).not.toHaveBeenCalled();
  });

  it("refuses a page whose path value is unsafe", async () => {
    const resolve = jest.fn();
    const answer = await decideGuard({
      pattern: CHECKS,
      values: { checkId: "../x" },
      staffCookie: "c",
      resolve,
    });
    expect(answer).toEqual({ kind: "no-access" });
    expect(resolve).not.toHaveBeenCalled();
  });

  it("sends a signed-out request to sign-in with this page as returnTo", async () => {
    const resolve = jest.fn().mockResolvedValue(refused("NOT_SIGNED_IN"));
    const answer = await decideGuard({
      pattern: CHECKS,
      values: { checkId: "LOS-01" },
      staffCookie: undefined,
      resolve,
    });
    expect(answer).toEqual({
      kind: "sign-in",
      redirectTo: "/internal/sign-in?returnTo=%2Finternal%2Frules%2Fchecks%2FLOS-01",
    });
    expect(resolve).toHaveBeenCalledWith({});
  });

  it("treats an empty cookie as no cookie", async () => {
    const resolve = jest.fn().mockResolvedValue(refused("NOT_SIGNED_IN"));
    await decideGuard({ pattern: HOME_PAGE, staffCookie: "", resolve });
    expect(resolve).toHaveBeenCalledWith({});
  });

  it("answers the fail-closed page, with no redirect, when the store cannot be read", async () => {
    for (const resolve of [
      async () => refused("STORE_UNAVAILABLE"),
      async () => {
        throw new Error("down");
      },
    ]) {
      expect(await decideGuard({ pattern: HOME_PAGE, staffCookie: "c", resolve })).toEqual({
        kind: "unavailable",
      });
    }
  });

  it("builds the sign-in address with an encoded returnTo", () => {
    expect(signInAddress("/internal")).toBe("/internal/sign-in?returnTo=%2Finternal");
  });
});

describe("guardPage", () => {
  beforeEach(() => {
    jar.get.mockReset();
    resolveStaffSession.mockReset();
    redirect.mockClear();
  });

  it("reads hbc_staff and answers the decision", async () => {
    const { guardPage, STAFF_COOKIE_NAME } = await import("@/units/internal-ui/access/guardPage");
    jar.get.mockReturnValue({ value: "signed" });
    resolveStaffSession.mockResolvedValue(session(["support"]));
    expect(await guardPage(HOME_PAGE)).toMatchObject({ kind: "allowed" });
    expect(jar.get).toHaveBeenCalledWith(STAFF_COOKIE_NAME);
    expect(STAFF_COOKIE_NAME).toBe("hbc_staff");
    expect(resolveStaffSession).toHaveBeenCalledWith({ staffCookie: "signed" });
  });

  it("waits for the request before the session check reads the clock (Group 4 prerender log)", async () => {
    const { guardPage } = await import("@/units/internal-ui/access/guardPage");
    order.length = 0;
    jar.get.mockReturnValue({ value: "signed" });
    resolveStaffSession.mockImplementation(async () => {
      order.push("resolve");
      return session(["ops"]);
    });
    await guardPage(HOME_PAGE);
    expect(order).toEqual(["connection", "resolve"]);
  });

  it("passes path values through", async () => {
    const { guardPage } = await import("@/units/internal-ui/access/guardPage");
    jar.get.mockReturnValue(undefined);
    resolveStaffSession.mockResolvedValue(session(["ops"]));
    expect(await guardPage(CHECKS, { checkId: "LOS-01" })).toMatchObject({ kind: "allowed" });
  });

  it("redirects a signed-out request to sign-in", async () => {
    const { guardPage } = await import("@/units/internal-ui/access/guardPage");
    jar.get.mockReturnValue(undefined);
    resolveStaffSession.mockResolvedValue(refused("NOT_SIGNED_IN"));
    await expect(guardPage(HOME_PAGE)).rejects.toThrow(
      "redirect:/internal/sign-in?returnTo=%2Finternal",
    );
  });
});

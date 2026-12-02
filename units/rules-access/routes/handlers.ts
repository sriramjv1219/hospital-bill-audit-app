import "server-only";
import { z } from "zod";
import type { Result } from "@/contracts/types/errors";
import { ok } from "@/contracts/server/errors/result";
import { AccountRefBody, AddAccountBody, SetRolesBody } from "@/contracts/server/schemas/requests";
import type { StaffRole } from "@/contracts/types/interfaces/units";
import {
  internalBoundary,
  type Caller,
  type InternalHandler,
  type InternalReply,
} from "@/units/rules-access/routes/boundary";
import {
  clearLoginCookieHeader,
  clearStaffCookieHeader,
  loginCookieHeader,
  staffCookieHeader,
} from "@/units/rules-access/routes/cookies";

/*
 * The rules-access C2 routes of Bolt 12 (plan Step 19; contract-summary.md C2, CN-14, CN-15): staff
 * sign-in, the callback, step-up and sign-out, the health route, account management and the access
 * log. Each is built with {@link internalBoundary}. Account IDs travel in request bodies, never in a
 * path. The other C2 routes come with Bolt 13 (rules), test-set-quality (U10) and internal-ui (U11).
 */

const NO_BODY = z.undefined();
const NO_QUERY = z.strictObject({});
const ALL_ROLES: readonly StaffRole[] = ["ops", "domain-admin", "support"];

/** `?returnTo=` on the sign-in and step-up starts; checked against the internal paths later. */
const ReturnQuery = z.strictObject({ returnTo: z.string().min(1).max(200).optional() });

/**
 * The provider's answer on the callback: a few short parameters (`code`, `state`, `iss`, `error`, and
 * whatever else the provider adds). openid-client checks the ones that matter; the size is bounded here.
 */
const CallbackQuery = z
  .record(z.string().min(1).max(40), z.string().max(4096))
  .refine((q) => Object.keys(q).length <= 12, "too many parameters");

/** `?after=&limit=` of the list routes (performance design 4: at most 200 rows a page). */
const PageQuery = z.strictObject({
  after: z.string().min(1).max(200).optional(),
  limit: z
    .string()
    .regex(/^[1-9][0-9]{0,2}$/)
    .transform(Number)
    .pipe(z.int().max(200))
    .optional(),
});

const input = <Q extends z.ZodType, B extends z.ZodType>(query: Q, body: B) =>
  z.strictObject({ query, body });

const found = (location: string, cookies: string[] = []): InternalReply => ({
  status: 302,
  headers: { Location: location },
  cookies,
});

const json = (status: number, body: unknown): Result<InternalReply> => ok({ status, json: body });
const empty = (status = 204): Result<InternalReply> => ok({ status });

const page = (query: { after?: string; limit?: number }) => ({
  ...(query.after !== undefined ? { after: query.after } : {}),
  ...(query.limit !== undefined ? { limit: query.limit } : {}),
});

const callerOf = (caller: Caller | undefined): Caller => {
  // The wrapper only runs a session route's call with a caller; reaching here without one is a bug.
  if (!caller) throw new Error("session route without a caller");
  return caller;
};

const signInStart = internalBoundary(
  {
    changesState: false,
    access: "public",
    rateLimit: "sign-in",
    input: input(ReturnQuery, NO_BODY),
  },
  async ({ input: i, access }) => {
    const started = await access.beginSignIn(i.query.returnTo ?? null);
    if (!started.ok) return started;
    return ok(found(started.value.redirect.href, [loginCookieHeader(started.value.loginCookie)]));
  },
);

const callback = internalBoundary(
  {
    changesState: false,
    access: "public",
    rateLimit: "sign-in",
    input: input(CallbackQuery, NO_BODY),
    // The login values are single-use: cleared whatever the outcome (security-design.md 1).
    alwaysCookies: [clearLoginCookieHeader()],
  },
  async ({ access, requestUrl, loginCookie, staffCookie, clientAddress, siteOrigin }) => {
    const registered =
      access.settings.oidc?.redirectUri ?? `${siteOrigin}/internal/api/auth/callback`;
    // The provider's parameters on the registered address, never the request's own host (NFR7.14).
    const callbackUrl = new URL(registered);
    callbackUrl.search = requestUrl.search;
    const done = await access.completeCallback({
      callback: callbackUrl,
      loginCookie,
      sessionCookie: staffCookie,
      clientAddress,
    });
    if (!done.ok) return done;
    const cookies = done.value.cookie ? [staffCookieHeader(done.value.cookie)] : [];
    return ok(found(`${siteOrigin}${done.value.returnTo}`, cookies));
  },
);

const stepUpStart = internalBoundary(
  {
    changesState: false,
    access: "session",
    roles: ALL_ROLES,
    rateLimit: "sign-in",
    input: input(ReturnQuery, NO_BODY),
  },
  async ({ input: i, access, staffCookie }) => {
    const started = await access.beginStepUp(staffCookie, i.query.returnTo ?? null);
    if (!started.ok) return started;
    return ok(found(started.value.redirect.href, [loginCookieHeader(started.value.loginCookie)]));
  },
);

const signOut = internalBoundary(
  {
    changesState: true,
    access: "public",
    rateLimit: "none",
    input: input(NO_QUERY, NO_BODY),
    // The cookie is cleared even when the entry cannot be written; the session is ended first.
    alwaysCookies: [clearStaffCookieHeader()],
  },
  async ({ access, staffCookie, siteOrigin }) => {
    const ended = await access.signOut(
      staffCookie,
      `${siteOrigin}${access.settings.signedOutPath}`,
    );
    if (!ended.ok) return ended;
    return ok({
      status: 204,
      ...(ended.value ? { headers: { Link: `<${ended.value.href}>; rel="end-session"` } } : {}),
    });
  },
);

const health = internalBoundary(
  { changesState: false, access: "public", rateLimit: "none", input: input(NO_QUERY, NO_BODY) },
  async ({ access }) => {
    const pinged = await access.store.ping();
    return pinged.ok ? json(200, { status: "ok" }) : pinged;
  },
);

const listAccounts = internalBoundary(
  {
    changesState: false,
    access: "session",
    roles: ["ops"],
    rateLimit: "api",
    input: input(PageQuery, NO_BODY),
  },
  async ({ input: i, caller, container }) => {
    const listed = await container.rulesAccess.listAccounts({
      staffId: callerOf(caller).staffId,
      ...page(i.query),
    });
    return listed.ok ? json(200, listed.value) : listed;
  },
);

const addAccount = internalBoundary(
  {
    changesState: true,
    access: "session",
    roles: ["ops"],
    rateLimit: "api",
    body: "json",
    input: input(NO_QUERY, AddAccountBody),
  },
  async ({ input: i, caller, container }) => {
    const added = await container.rulesAccess.addAccount({ ...callerOf(caller), ...i.body });
    return added.ok ? json(201, added.value) : added;
  },
);

const setRoles = internalBoundary(
  {
    changesState: true,
    access: "session",
    roles: ["ops"],
    rateLimit: "api",
    body: "json",
    input: input(NO_QUERY, SetRolesBody),
  },
  async ({ input: i, caller, container }) => {
    const set = await container.rulesAccess.setRoles({ ...callerOf(caller), ...i.body });
    return set.ok ? empty() : set;
  },
);

const accountSwitch = (which: "deactivateAccount" | "activateAccount") =>
  internalBoundary(
    {
      changesState: true,
      access: "session",
      roles: ["ops"],
      rateLimit: "api",
      body: "json",
      input: input(NO_QUERY, AccountRefBody),
    },
    async ({ input: i, caller, container }) => {
      const done = await container.rulesAccess[which]({ ...callerOf(caller), ...i.body });
      return done.ok ? empty() : done;
    },
  );

const readAccessLog = internalBoundary(
  {
    changesState: false,
    access: "session",
    roles: ["ops"],
    // `readAccessLog` runs `authorize`, so a refused reading is written to the log too (BR11.7).
    authorizeInCall: true,
    rateLimit: "api",
    input: input(PageQuery, NO_BODY),
  },
  async ({ input: i, caller, container }) => {
    const read = await container.rulesAccess.readAccessLog({
      staffId: callerOf(caller).staffId,
      ...page(i.query),
    });
    return read.ok ? json(200, read.value) : read;
  },
);

/** Every built C2 route by OpenAPI path (under `/internal/api`) and method. */
export const INTERNAL_ROUTES: Readonly<Record<string, Readonly<Record<string, InternalHandler>>>> =
  {
    "/auth/sign-in": { GET: signInStart },
    "/auth/callback": { GET: callback },
    "/auth/step-up": { GET: stepUpStart },
    "/auth/sign-out": { POST: signOut },
    "/health": { GET: health },
    "/accounts": { GET: listAccounts, POST: addAccount },
    "/accounts/roles": { PUT: setRoles },
    "/accounts/deactivate": { POST: accountSwitch("deactivateAccount") },
    "/accounts/activate": { POST: accountSwitch("activateAccount") },
    "/access-log": { GET: readAccessLog },
  };

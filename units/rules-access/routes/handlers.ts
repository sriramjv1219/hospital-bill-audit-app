import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import { logFault } from "@/contracts/server/log/logger";
import { ids } from "@/contracts/server/schemas/primitives";
import { REFERENCE_LISTS } from "@/contracts/server/vocabulary/vocabulary";
import { signInFailureLocation } from "@/contracts/shared/auth/signInReasons";
import { SECOND_STEP_REASON } from "@/units/rules-access/auth/signIn";
import {
  AccountRefBody,
  AddAccountBody,
  ApproveChangeBody,
  changeSetBodyFor,
  CheckStateBody,
  ProposeChangeBody,
  SetRolesBody,
} from "@/contracts/server/schemas/requests";
import type { StaffRole } from "@/contracts/types/interfaces/units";
import {
  internalBoundary,
  MAX_CHANGE_SET_BYTES,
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
 * The rules-access C2 routes (contract-summary.md C2, CN-14, CN-15, CN-16). Bolt 12 (plan Step 19):
 * staff sign-in, the callback, step-up and sign-out, the health route, account management and the
 * access log. Bolt 13 (plan Step 26): the rule lists, change sets for reference items, catalogue
 * entries and labelling settings, approval and withdrawal, "switch now", the declaration sync, the
 * snapshot export and anonymising an account. Each is built with {@link internalBoundary}. Account IDs
 * travel in request bodies, never in a path. The test-set, accuracy-run, promotion, dashboard and
 * support routes belong to test-set-quality (U10); promotion reaches `setCheckLive` from there.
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

/**
 * Where a failed callback sends the browser (internal-ui W2 step 2; CN-IU11): the sign-in page with
 * one reason of the closed list. `second-step` only for a known, active account that skipped its
 * second factor; every other failure, including a refused step-up, is `failed`.
 */
export function callbackFailureLocation(error: { readonly code: string; readonly reason: string }) {
  return signInFailureLocation(
    error.code === "NOT_SIGNED_IN" && error.reason === SECOND_STEP_REASON
      ? "second-step"
      : "failed",
  );
}

const callback = internalBoundary(
  {
    changesState: false,
    access: "public",
    rateLimit: "sign-in",
    input: input(CallbackQuery, NO_BODY),
    // The login values are single-use: cleared whatever the outcome (security-design.md 1).
    alwaysCookies: [clearLoginCookieHeader()],
    // A navigation, never a script call: a failure goes back to the sign-in page (CN-IU11).
    failureRedirect: callbackFailureLocation,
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
    // A refused step-up of a live session: back to its page, 303 like every failure (W3 step 6).
    if (done.value.stepUpRefused)
      return ok({ status: 303, headers: { Location: `${siteOrigin}${done.value.returnTo}` } });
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

const accountSwitch = (which: "deactivateAccount" | "activateAccount" | "anonymiseAccount") =>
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

// ---------- Bolt 13: the rule library (plan Step 26; US8.1, US8.2, US8.4) ----------

const CheckParams = z.strictObject({ checkId: ids.CheckId });
const ChangeParams = z.strictObject({ changeId: ids.ChangeId });
const RULE_READERS: readonly StaffRole[] = ["ops", "domain-admin"];

/** A list route of the library for ops and domain admins (NFR15; performance design 4). */
const libraryList = (which: "listChecks" | "listChanges" | "listOverdue") =>
  internalBoundary(
    {
      changesState: false,
      access: "session",
      roles: RULE_READERS,
      rateLimit: "api",
      input: input(PageQuery, NO_BODY),
    },
    async ({ input: i, caller, container }) => {
      const listed = await container.rulesAccess[which]({
        staffId: callerOf(caller).staffId,
        ...page(i.query),
      });
      return listed.ok ? json(200, listed.value) : listed;
    },
  );

/** `GET /rules/reference-items` with the `list` filter (CN-IU8): its own query, extending the page. */
const referenceItemList = internalBoundary(
  {
    changesState: false,
    access: "session",
    roles: RULE_READERS,
    rateLimit: "api",
    input: input(PageQuery.extend({ list: z.enum(REFERENCE_LISTS).optional() }), NO_BODY),
  },
  async ({ input: i, caller, container }) => {
    const listed = await container.rulesAccess.listItems({
      staffId: callerOf(caller).staffId,
      ...page(i.query),
      ...(i.query.list !== undefined ? { list: i.query.list } : {}),
    });
    return listed.ok ? json(200, listed.value) : listed;
  },
);

/** `GET /rules/catalogue-entries` (CN-IU5): domain admin, the role of the matching write. */
const catalogueEntryList = internalBoundary(
  {
    changesState: false,
    access: "session",
    roles: ["domain-admin"],
    // The unit runs `authorize`, so a role refusal is logged too (CN-IU4, CN-IU5; BR11.3).
    authorizeInCall: true,
    rateLimit: "api",
    input: input(PageQuery, NO_BODY),
  },
  async ({ input: i, caller, container }) => {
    const listed = await container.rulesAccess.listCatalogueEntries({
      staffId: callerOf(caller).staffId,
      ...page(i.query),
    });
    return listed.ok ? json(200, listed.value) : listed;
  },
);

/** `GET /rules/labelling-settings` (CN-IU5): domain admin. */
const labellingSettingsRead = internalBoundary(
  {
    changesState: false,
    access: "session",
    roles: ["domain-admin"],
    // The unit runs `authorize`, so a role refusal is logged too (CN-IU4, CN-IU5; BR11.3).
    authorizeInCall: true,
    rateLimit: "api",
    input: input(NO_QUERY, NO_BODY),
  },
  async ({ caller, container }) => {
    const read = await container.rulesAccess.readLabellingSettings({
      staffId: callerOf(caller).staffId,
    });
    return read.ok ? json(200, read.value) : read;
  },
);

/** The `?after=&limit=` of one change's edits (CN-IU4): `after` is an edit position. */
const EditPageQuery = z.strictObject({
  after: z
    .string()
    .regex(/^(0|[1-9][0-9]{0,4})$/)
    .optional(),
  limit: PageQuery.shape.limit,
});

/** `GET /rules/changes/{changeId}` (CN-IU4): the change and a page of its edits with before values. */
const changeRead = internalBoundary(
  {
    changesState: false,
    access: "session",
    roles: RULE_READERS,
    // The unit runs `authorize`, so a role refusal is logged too (CN-IU4, CN-IU5; BR11.3).
    authorizeInCall: true,
    rateLimit: "api",
    pathParams: true,
    input: z.strictObject({ query: EditPageQuery, body: NO_BODY, params: ChangeParams }),
  },
  async ({ input: i, caller, container }) => {
    const read = await container.rulesAccess.readChange({
      staffId: callerOf(caller).staffId,
      changeId: i.params.changeId,
      ...page(i.query),
    });
    return read.ok ? json(200, read.value) : read;
  },
);

/**
 * A change-set route (W2; FR14.2, BR2.1 to BR2.4): the change is proposed and waits for approval
 * (202 with its ID and any keep-live warnings, R-15). A refusal lists the failing edits (BR2.3). The
 * role check of the route lets both library roles in; the unit decides by what the edits touch (check
 * edits need ops, everything else a domain admin; BR10.2).
 */
const proposeRoute = (bodySchema: z.ZodType, roles: readonly StaffRole[]) =>
  internalBoundary(
    {
      changesState: true,
      access: "session",
      roles,
      rateLimit: "api",
      body: "json",
      maxBodyBytes: MAX_CHANGE_SET_BYTES,
      input: input(NO_QUERY, bodySchema),
    },
    async ({ input: i, caller, container }) => {
      const proposed = await container.rulesAccess.proposeChange({
        staffId: callerOf(caller).staffId,
        ...(i.body as Omit<Parameters<typeof container.rulesAccess.proposeChange>[0], "staffId">),
      });
      return proposed.ok ? json(202, proposed.value) : proposed;
    },
  );

const approveChange = internalBoundary(
  {
    changesState: true,
    access: "session",
    roles: RULE_READERS,
    rateLimit: "api",
    body: "json",
    pathParams: true,
    input: z.strictObject({ query: NO_QUERY, body: ApproveChangeBody, params: ChangeParams }),
  },
  async ({ input: i, caller, container }) => {
    const approved = await container.rulesAccess.approveChange({
      ...callerOf(caller),
      changeId: i.params.changeId,
      ...i.body,
    });
    return approved.ok ? json(200, approved.value) : approved;
  },
);

const withdrawChange = internalBoundary(
  {
    changesState: true,
    access: "session",
    roles: RULE_READERS,
    rateLimit: "api",
    pathParams: true,
    input: z.strictObject({ query: NO_QUERY, body: NO_BODY, params: ChangeParams }),
  },
  async ({ input: i, caller, container }) => {
    const withdrawn = await container.rulesAccess.withdrawChange({
      staffId: callerOf(caller).staffId,
      changeId: i.params.changeId,
    });
    return withdrawn.ok ? empty() : withdrawn;
  },
);

/** "Switch now" (BR4.5, BR4.6; CN-14, CN-16): proposed and approved at once, 200 with the new version. */
const switchCheckState = internalBoundary(
  {
    changesState: true,
    access: "session",
    roles: ["ops"],
    rateLimit: "api",
    body: "json",
    pathParams: true,
    input: z.strictObject({ query: NO_QUERY, body: CheckStateBody, params: CheckParams }),
  },
  async ({ input: i, caller, container }) => {
    const switched = await container.rulesAccess.switchCheckState({
      ...callerOf(caller),
      checkId: i.params.checkId,
      ...i.body,
    });
    return switched.ok ? json(200, switched.value) : switched;
  },
);

/** The declaration sync (BR4.2, BR4.3; R-21): its own approval and version, or none when nothing differs. */
const declarationSync = internalBoundary(
  {
    changesState: true,
    access: "session",
    roles: ["ops"],
    rateLimit: "api",
    input: input(NO_QUERY, NO_BODY),
  },
  async ({ caller, container }) => {
    const synced = await container.rulesAccess.syncDeclarations(callerOf(caller));
    return synced.ok ? json(200, synced.value) : synced;
  },
);

/** The rule snapshot file for the offline accuracy runner (C13; BR5.9): ops with a fresh second factor. */
const snapshotExport = internalBoundary(
  {
    changesState: false,
    access: "session",
    roles: ["ops"],
    rateLimit: "api",
    input: input(NO_QUERY, NO_BODY),
  },
  async ({ caller, container }) => {
    const file = await container.rulesAccess.exportSnapshotFile(callerOf(caller));
    if (!file.ok) return file;
    return ok({
      status: 200,
      bytes: file.value,
      headers: {
        "Content-Type": "application/json",
        "Content-Disposition": 'attachment; filename="rule-snapshot.json"',
      },
    });
  },
);

/** Every built C2 route by OpenAPI path (under `/internal/api`) and method. */
// ---------- Support material (internal-ui W23; internal-ui code-generation Step 12) ----------

/** The support material's file: Markdown in the repository, reviewed by the founder (AC10.4.1). */
export const SUPPORT_MATERIAL_FILE = path.join(process.cwd(), "text", "support-material.md");

let supportMaterial: string | undefined;

/**
 * The support material's text, read once per process. The default path is written out in full so
 * the build traces only that file; a test passes another file.
 */
export async function readSupportMaterial(file = SUPPORT_MATERIAL_FILE): Promise<Result<string>> {
  if (supportMaterial !== undefined && file === SUPPORT_MATERIAL_FILE) return ok(supportMaterial);
  try {
    const text =
      file === SUPPORT_MATERIAL_FILE
        ? await readFile(path.join(process.cwd(), "text", "support-material.md"), "utf8")
        : await readFile(/* turbopackIgnore: true */ file, "utf8");
    if (file === SUPPORT_MATERIAL_FILE) supportMaterial = text;
    return ok(text);
  } catch (error) {
    logFault("route.fault", error, {});
    return fail("STORE_UNAVAILABLE", "the support material could not be read");
  }
}

/**
 * `GET /support-material` (C2; W23): the support material as Markdown, for support, ops and domain
 * admin. It holds no personal data, so, like the library reads, it writes no access-log entry; the
 * boundary checks the role (deny by default) and answers `no-store`.
 */
const supportMaterialRead = internalBoundary(
  {
    changesState: false,
    access: "session",
    roles: ["support", "ops", "domain-admin"],
    rateLimit: "api",
    input: z.strictObject({ query: z.strictObject({}), body: z.undefined() }),
  },
  async () => {
    const text = await readSupportMaterial();
    return text.ok ? ok({ status: 200, json: { format: "markdown", text: text.value } }) : text;
  },
);

export const INTERNAL_ROUTES: Readonly<Record<string, Readonly<Record<string, InternalHandler>>>> =
  {
    "/auth/sign-in": { GET: signInStart },
    "/support-material": { GET: supportMaterialRead },
    "/auth/callback": { GET: callback },
    "/auth/step-up": { GET: stepUpStart },
    "/auth/sign-out": { POST: signOut },
    "/health": { GET: health },
    "/accounts": { GET: listAccounts, POST: addAccount },
    "/accounts/roles": { PUT: setRoles },
    "/accounts/deactivate": { POST: accountSwitch("deactivateAccount") },
    "/accounts/activate": { POST: accountSwitch("activateAccount") },
    "/accounts/anonymise": { POST: accountSwitch("anonymiseAccount") },
    "/access-log": { GET: readAccessLog },
    "/rules/checks": { GET: libraryList("listChecks") },
    "/rules/checks/{checkId}/state": { PUT: switchCheckState },
    "/rules/reference-items": {
      GET: referenceItemList,
      POST: proposeRoute(changeSetBodyFor("reference-item"), ["domain-admin"]),
    },
    "/rules/catalogue-entries": {
      GET: catalogueEntryList,
      POST: proposeRoute(changeSetBodyFor("catalogue-entry"), ["domain-admin"]),
    },
    "/rules/labelling-settings": {
      GET: labellingSettingsRead,
      PUT: proposeRoute(changeSetBodyFor("labelling-settings"), ["domain-admin"]),
    },
    "/rules/overdue": { GET: libraryList("listOverdue") },
    "/rules/changes": {
      GET: libraryList("listChanges"),
      POST: proposeRoute(ProposeChangeBody, RULE_READERS),
    },
    "/rules/changes/{changeId}": { GET: changeRead },
    "/rules/changes/{changeId}/approve": { POST: approveChange },
    "/rules/changes/{changeId}/withdraw": { POST: withdrawChange },
    "/rules/declaration-sync": { POST: declarationSync },
    "/rules/snapshot-export": { GET: snapshotExport },
  };

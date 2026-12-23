// The Bolt 12 demo through the real app and browser (plan Step 19; US10.2): a signed-out request is
// refused, a sign-in with a second factor is allowed, the access is logged, and a cross-site POST is
// refused. The identity provider is the local fake one; every account and subject is invented.
import { expect, test, type Page } from "@playwright/test";
import { CLIENT_ADDRESS_HEADER, FAKE_PROVIDER } from "../../../playwright.config";

const OPS = "synthetic-e2e-ops";

/** Each test gets its own client address, so the per-address sign-in limit never couples tests. */
async function ownAddress(page: Page) {
  const n = Math.floor(Math.random() * 250) + 1;
  const m = Math.floor(Math.random() * 250) + 1;
  await page.context().setExtraHTTPHeaders({ [CLIENT_ADDRESS_HEADER]: `198.18.${n}.${m}` });
}

/** Tells the fake provider how the next sign-in goes. */
async function nextSignIn(page: Page, subject: string, amr: string[] = ["pwd", "mfa"]) {
  const set = await page.request.post(`${FAKE_PROVIDER}/_control`, {
    data: { subject, amr, authAgeSeconds: 5 },
  });
  expect(set.ok()).toBe(true);
}

async function signIn(page: Page, subject: string, amr?: string[]) {
  await nextSignIn(page, subject, amr);
  return page.goto("/internal/api/auth/sign-in?returnTo=/internal");
}

test.beforeEach(async ({ page }) => {
  await ownAddress(page);
});

test("a signed-out request to an internal route is refused", async ({ page }) => {
  const answer = await page.request.get("/internal/api/accounts");
  expect(answer.status()).toBe(401);
  expect(await answer.json()).toMatchObject({ code: "NOT_SIGNED_IN" });
  expect(answer.headers()["cache-control"]).toBe("no-store");
});

test("a sign-in with a second factor is allowed and the access is logged", async ({ page }) => {
  await signIn(page, OPS);
  expect(new URL(page.url()).pathname).toBe("/internal");
  const cookie = (await page.context().cookies()).find((c) => c.name === "hbc_staff");
  expect(cookie).toMatchObject({
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    path: "/internal",
  });
  expect((await page.context().cookies()).some((c) => c.name === "hbc_staff_login")).toBe(false);

  const accounts = await page.request.get("/internal/api/accounts");
  expect(accounts.status()).toBe(200);
  const log = await page.request.get("/internal/api/access-log");
  expect(log.status()).toBe(200);
  const rows = ((await log.json()) as { rows: { action: string; targetType: string }[] }).rows;
  expect(rows).toContainEqual(
    expect.objectContaining({ action: "sign-in", targetType: "staff-session" }),
  );
  expect(rows).toContainEqual(
    expect.objectContaining({ action: "read", targetType: "access-log" }),
  );
});

test("a sign-in without a second factor is refused and lands on sign-in with second-step", async ({
  page,
}) => {
  const answer = await signIn(page, OPS, ["pwd"]);
  // The callback answers 303 to the sign-in page (CN-IU11); the browser follows it.
  expect(answer?.status()).toBe(200);
  const landed = new URL(page.url());
  expect(landed.pathname).toBe("/internal/sign-in");
  expect(landed.search).toBe("?reason=second-step");
  await expect(page.getByTestId("sign-in").getByRole("alert")).toHaveText(
    "This account needs the second step to sign in.",
  );
  expect((await page.context().cookies()).some((c) => c.name === "hbc_staff")).toBe(false);
});

test("a failed callback answers 303 to sign-in with no body and no session (CN-IU11)", async ({
  page,
}) => {
  const query = `?error=access_denied&error_description=${encodeURIComponent(
    "synthetic-person@example.test",
  )}&state=synthetic-state`;
  const raw = await page.request.get(`/internal/api/auth/callback${query}`, { maxRedirects: 0 });
  expect(raw.status()).toBe(303);
  expect(raw.headers()["location"]).toBe("/internal/sign-in?reason=failed");
  expect(raw.headers()["cache-control"]).toBe("no-store");
  expect(await raw.text()).toBe("");
  await page.goto(`/internal/api/auth/callback${query}`);
  expect(new URL(page.url()).search).toBe("?reason=failed");
  await expect(page.getByTestId("sign-in").getByRole("alert")).toHaveText(
    "We couldn't sign you in. Check your details and try again.",
  );
  expect(await page.content()).not.toContain("synthetic-person");
  expect((await page.context().cookies()).some((c) => c.name === "hbc_staff")).toBe(false);
});

test("a cross-site POST is refused and the session lives on; sign-out from our site ends it", async ({
  page,
}) => {
  await signIn(page, OPS);
  const crossSite = await page.request.post("/internal/api/auth/sign-out", {
    headers: { Origin: "https://attacker.example" },
  });
  expect(crossSite.status()).toBe(403);
  expect(await crossSite.json()).toMatchObject({ code: "ORIGIN_REJECTED" });
  expect((await page.request.get("/internal/api/accounts")).status()).toBe(200);

  const own = await page.request.post("/internal/api/auth/sign-out", {
    headers: { Origin: new URL(page.url()).origin },
  });
  expect(own.status()).toBe(204);
  expect((await page.request.get("/internal/api/accounts")).status()).toBe(401);
});

test("the health route answers without a session", async ({ page }) => {
  const answer = await page.request.get("/internal/api/health");
  expect(answer.status()).toBe(200);
  expect(await answer.json()).toEqual({ status: "ok" });
});

// The four feedback routes on the production build (feedback-insights plan Step 20; NFR7.4, NFR7.9;
// D-CD8). This unit has no screen: family-ui owns the feedback and storage screens. Every answer is
// `Cache-Control: no-store` with `X-Content-Type-Options: nosniff`, a foreign Origin is refused with
// 403, a request without a session with 401, and a second request reaches the server rather than a
// cache. Only made-up IDs and the synthetic skeleton session are used.
import { expect, test, type APIRequestContext, type APIResponse } from "@playwright/test";
import { BASE_URL, passStartScreen } from "../skeleton/helpers";

const FOREIGN = "https://elsewhere.example";
const FINDING = "fnd_AAAAAAAAAAAAAAAAAAAAAA";

interface RouteCall {
  readonly name: string;
  call(request: APIRequestContext, origin: string): Promise<APIResponse>;
}

const ROUTES: readonly RouteCall[] = [
  {
    name: "PUT /api/findings/{findingId}/rating",
    call: (r, origin) =>
      r.put(`/api/findings/${FINDING}/rating`, {
        headers: { Origin: origin },
        data: { rating: "helpful" },
      }),
  },
  {
    name: "DELETE /api/findings/{findingId}/rating",
    call: (r, origin) =>
      r.delete(`/api/findings/${FINDING}/rating`, { headers: { Origin: origin } }),
  },
  {
    name: "PUT /api/plan",
    call: (r, origin) =>
      r.put("/api/plan", { headers: { Origin: origin }, data: { answer: "not-decided" } }),
  },
  {
    name: "POST /api/insurance-interest",
    call: (r, origin) => r.post("/api/insurance-interest", { headers: { Origin: origin } }),
  },
];

/** The answer may not be kept by any cache and is never sniffed (NFR7.4). */
function expectUncached(response: APIResponse) {
  const headers = response.headers();
  expect(headers["cache-control"]).toBe("no-store");
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["age"]).toBeUndefined();
  expect(headers["x-nextjs-cache"]).toBeUndefined();
  expect(headers["x-nextjs-prerender"]).toBeUndefined();
  expect(headers["etag"]).toBeUndefined();
}

for (const route of ROUTES) {
  test(`${route.name} refuses a foreign Origin with 403 and no session with 401`, async ({
    playwright,
  }) => {
    const request = await playwright.request.newContext({ baseURL: BASE_URL });
    try {
      const foreign = await route.call(request, FOREIGN);
      expect(foreign.status()).toBe(403);
      expectUncached(foreign);
      const noSession = await route.call(request, BASE_URL);
      expect(noSession.status()).toBe(401);
      expectUncached(noSession);
      expect((await noSession.json()).code).toBe("SESSION_INVALID");
    } finally {
      await request.dispose();
    }
  });
}

test("PUT /api/plan answers 204, an unknown code 422, and a repeat reaches the server", async ({
  page,
}) => {
  await passStartScreen(page);
  const headers = { Origin: BASE_URL };

  const saved = await page.request.put("/api/plan", { headers, data: { answer: "not-decided" } });
  expect(saved.status()).toBe(204);
  expectUncached(saved);

  const unknown = await page.request.put("/api/plan", { headers, data: { answer: "buy-a-boat" } });
  expect(unknown.status()).toBe(422);
  expectUncached(unknown);

  // A second request is answered by the server: the replacement answer is accepted again.
  const again = await page.request.put("/api/plan", {
    headers,
    data: { answer: "talk-to-billing-desk" },
  });
  expect(again.status()).toBe(204);
  expectUncached(again);

  const foreign = await page.request.put("/api/plan", {
    headers: { Origin: FOREIGN },
    data: { answer: "not-decided" },
  });
  expect(foreign.status()).toBe(403);

  // Once the session is discarded, the same request is refused: no cache answered it.
  const discarded = await page.request.delete("/api/session", { headers });
  expect(discarded.status()).toBe(202);
  const after = await page.request.put("/api/plan", { headers, data: { answer: "not-decided" } });
  expect(after.status()).toBe(401);
  expectUncached(after);
});

test("POST /api/insurance-interest answers 204 twice for a session with no case", async ({
  page,
}) => {
  await passStartScreen(page);
  const headers = { Origin: BASE_URL };
  for (let i = 0; i < 2; i += 1) {
    const counted = await page.request.post("/api/insurance-interest", { headers });
    expect(counted.status()).toBe(204);
    expectUncached(counted);
  }
  await page.request.delete("/api/session", { headers });
});

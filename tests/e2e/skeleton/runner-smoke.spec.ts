// Runner readiness (plan Step 2): proves Playwright builds, starts and reaches the app.
import { expect, test } from "@playwright/test";

test("the app answers with the baseline security headers", async ({ page }) => {
  const response = await page.goto("/");
  expect(response?.status()).toBe(200);

  const headers = response!.headers();
  expect(headers["x-powered-by"]).toBeUndefined();
  expect(headers["x-content-type-options"]).toBe("nosniff");
  expect(headers["referrer-policy"]).toBe("no-referrer");
  expect(headers["content-security-policy"]).toContain("frame-ancestors 'none'");
  expect(headers["strict-transport-security"]).toContain("max-age=63072000");
});

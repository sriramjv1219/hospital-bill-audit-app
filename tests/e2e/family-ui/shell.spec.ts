// family-ui code generation Step 18 (NFR7.3, NFR8.2, NFR11.1; BR10.1, BR10.2; security design
// section 2): the family layout is rendered per request. Every family address built so far answers
// the family policy with a fresh 16-byte nonce on every script and `no-store`, with no robots
// header; "Skip to content" is the first focus stop; the page is `lang="en"`; and the internal
// pages are unchanged. Phone project only. No bill is needed: nothing is uploaded. The step
// indicator test walks the start and consent screens first, because a fresh tab on /upload is
// sent back to the start screen.
import { expect, test, type APIResponse, type Response } from "@playwright/test";
import {
  answerNonce,
  familyPageAnswerRules,
  headerValues,
  nonceDiffers,
  onePolicyHeader,
} from "@/contracts/shared/security/pageAnswerRules";
import { ROBOTS_HEADER_VALUE } from "@/units/internal-ui/policy/buildInternalPolicy";
import { passStartScreen } from "../skeleton/helpers";

/** The family addresses built so far (Group 2 adds /consent and /confirm; the rest come later). */
const FAMILY_ADDRESSES = ["/", "/consent", "/upload", "/progress", "/confirm", "/report"] as const;

async function checked(response: Response | APIResponse | null) {
  expect(response).not.toBeNull();
  const headers = headerValues(await response!.headersArray());
  // The baseline header of next.config.ts is still sent beside the page policy; the strict
  // one-header form is the per-merge policy check's (Step 50).
  const failures = familyPageAnswerRules(headers, await response!.text(), {
    allowBaseline: true,
  }).filter((r) => !r.pass);
  expect(failures).toEqual([]);
  return answerNonce(headers);
}

for (const address of FAMILY_ADDRESSES) {
  test(`${address} is rendered per request with a fresh nonce and no-store`, async ({ page }) => {
    const first = await checked(await page.goto(address));
    // The second answer is fetched without running the page: a fresh tab on /progress, /confirm
    // or /report is sent on by the screen itself, and a reload racing that move answers null.
    const second = await checked(await page.request.get(address));
    expect(nonceDiffers(first, second)).toEqual({ pass: true });
  });
}

test("the skip link is the first focus stop and leads to main#content", async ({ page }) => {
  await page.goto("/");
  await page.keyboard.press("Tab");
  const focused = page.locator(":focus");
  await expect(focused).toHaveAttribute("data-testid", "shell-skip-link");
  await expect(focused).toHaveText("Skip to content");
  await expect(focused).toBeVisible();
  await expect(page.locator("main#content")).toHaveCount(1);
});

test("every family page is lang=en with the shell around the screen", async ({ page }) => {
  for (const address of FAMILY_ADDRESSES) {
    await page.goto(address);
    await expect(page.locator("html")).toHaveAttribute("lang", "en");
    await expect(page.getByRole("banner")).toBeVisible();
    await expect(page.getByRole("main")).toBeVisible();
    await expect(page.getByTestId("shell-footer-disclaimer")).toHaveText(
      "Information only. Not legal, medical or financial advice.",
    );
  }
});

test("the step indicator shows on /upload and not on /", async ({ page }) => {
  await passStartScreen(page);
  await expect(page.getByRole("list", { name: "Progress" })).toBeVisible();
  await page.goto("/");
  await expect(page.getByRole("list", { name: "Progress" })).toHaveCount(0);
});

test("the footer's dialog opens in place and returns focus", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("shell-footer-privacy").click();
  await expect(page.getByRole("dialog", { name: "Your privacy, in short" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByTestId("shell-footer-privacy")).toBeFocused();
  expect(new URL(page.url()).pathname).toBe("/");
});

test("the internal pages keep their own policy and the robots header", async ({ page }) => {
  const response = await page.goto("/internal/sign-in");
  expect(response).not.toBeNull();
  const headers = headerValues(await response!.headersArray());
  expect(headers["x-robots-tag"]).toEqual([ROBOTS_HEADER_VALUE]);
  expect(onePolicyHeader(headers, { allowBaseline: true })).toEqual({ pass: true });
  await expect(page.getByTestId("shell-skip-link")).toHaveCount(0);
});

// The per-page happy path and No access case of each area spec (code-generation Step 49; NFR20.1;
// W1). For every page of the area: the account `accountFor` picks opens it and sees the page's own
// content; the account `refusedAccountFor` picks gets "No access" and no C2 data call is made.
// Every account and record is synthetic.
import { expect, test } from "@playwright/test";
import { pathOf } from "@/units/internal-ui/access/pageRoles";
import {
  accountFor,
  areaPages,
  CLASSIFIER_EXEMPT,
  PAGE_CONTENT,
  refusedAccountFor,
  type PageArea,
} from "./pages";
import { adminPage, ownAddress, signIn } from "./session";
import { Records } from "../records";

/** A well-formed made-up value for each slot, for the No access case (the guard reads nothing). */
const REFUSED_VALUES: Readonly<Record<string, string>> = {
  checkId: "chk_synthetic-refused",
  changeId: "chg_SyntheticRefusedAAAAAA",
  testBillId: "tbl_SyntheticRefusedAAAAAA",
  runId: "arn_SyntheticRefusedAAAAAA",
};

/** Registers the area's per-page cases in the calling spec. */
export function pageCases(area: PageArea): void {
  for (const pattern of areaPages(area)) {
    const content = PAGE_CONTENT[pattern]!;
    if (!CLASSIFIER_EXEMPT.has(pattern)) {
      test(`${pattern}: the allowed account sees its content`, async ({
        page,
        browser,
        baseURL,
      }) => {
        await ownAddress(page);
        const account = accountFor(pattern);
        if (account) await signIn(page, account);
        const values = await new Records(() => adminPage(browser, baseURL)).valuesFor(pattern);
        await page.goto(pathOf(pattern, values));
        await expect(page.getByTestId(content)).toBeVisible();
        await expect(page.getByTestId("no-access")).toHaveCount(0);
      });
    }
    const refused = refusedAccountFor(pattern);
    if (refused) {
      test(`${pattern}: ${refused.displayName} gets No access with no data read`, async ({
        page,
      }) => {
        await ownAddress(page);
        await signIn(page, refused);
        const calls: string[] = [];
        page.on("request", (r) => {
          const url = new URL(r.url());
          if (
            url.pathname.startsWith("/internal/api/") &&
            !url.pathname.startsWith("/internal/api/auth/")
          ) {
            calls.push(url.pathname);
          }
        });
        const values = Object.fromEntries(
          [...pattern.matchAll(/\{(\w+)\}/g)].map(([, slot]) => [slot!, REFUSED_VALUES[slot!]!]),
        );
        await page.goto(pathOf(pattern, values));
        await expect(page.getByTestId("no-access")).toBeVisible();
        await expect(page.getByTestId(content)).toHaveCount(0);
        await page.waitForLoadState("networkidle");
        expect(calls).toEqual([]);
      });
    }
  }
}

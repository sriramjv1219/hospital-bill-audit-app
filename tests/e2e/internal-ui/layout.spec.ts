// The layout check of every internal page (internal-ui code-generation Step 48; NFR11.2; AC7.8.5,
// AC7.8.6; BR6.7; performance-design section 7). Phone only. Each page at 320 CSS px wide with its
// text at 200%: the page itself never scrolls sideways (only table regions, which scroll inside
// their own area), and every control is at least 44 × 44 CSS px, links inside running text
// excepted. Every record is synthetic.
import { expect, test, type Page } from "@playwright/test";
import { pathOf } from "@/units/internal-ui/access/pageRoles";
import { NARROW_WIDTH, smallTargets, TEXT_ZOOM, type MeasuredTarget } from "./helpers/budget";
import { accountFor, builtPages } from "./helpers/pages";
import { adminPage, ownAddress, signIn } from "./helpers/session";
import { Records } from "./records";

/** What the page shows at the narrow width: sideways overflow, table regions, and the controls. */
async function measure(page: Page) {
  return page.evaluate(() => {
    const root = document.documentElement;
    const visible = (el: Element) => {
      const box = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return box.width > 1 && box.height > 1 && style.visibility !== "hidden";
    };
    const describe = (el: Element) =>
      `${el.tagName.toLowerCase()}${el.getAttribute("data-testid") ? `[${el.getAttribute("data-testid")}]` : ""} "${(el.textContent ?? "").trim().slice(0, 30)}"`;
    const insideTable = (el: Element) => el.closest('[data-slot="table-container"]') !== null;
    const wide = [...document.querySelectorAll("body *")]
      .filter((el) => visible(el) && !insideTable(el))
      .filter((el) => el.getBoundingClientRect().right > root.clientWidth + 1)
      .slice(0, 5)
      .map(describe);
    const tables = [...document.querySelectorAll('[data-slot="table-container"]')].map((el) => ({
      overflow: getComputedStyle(el).overflowX,
      right: el.getBoundingClientRect().right,
    }));
    const targets = [
      ...document.querySelectorAll(
        'button, a[href], select, textarea, input:not([type="hidden"]), [role="button"]',
      ),
    ]
      .filter((el) => !insideTable(el) || el.tagName !== "A")
      .map((el) => {
        const choice =
          el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio");
        const measured = choice ? (el.closest("label") ?? el) : el;
        const box = measured.getBoundingClientRect();
        return {
          what: describe(el),
          width: box.width,
          height: box.height,
          shown: visible(measured),
          inline: el.tagName === "A" && el.closest("p, dd, li > p") !== null,
        };
      })
      .filter((x) => x.shown);
    return {
      scrollWidth: root.scrollWidth,
      clientWidth: root.clientWidth,
      wide,
      tables,
      targets,
    };
  });
}

test.beforeEach(async ({ page }) => {
  await ownAddress(page);
});

for (const pattern of builtPages()) {
  test(`${pattern} fits 320 px at 200% text with 44 px targets`, async ({
    page,
    browser,
    baseURL,
  }) => {
    const account = accountFor(pattern);
    if (account) await signIn(page, account);
    const values = await new Records(() => adminPage(browser, baseURL)).valuesFor(pattern);
    await page.setViewportSize({ width: NARROW_WIDTH, height: 720 });
    await page.goto(pathOf(pattern, values), { waitUntil: "networkidle" });
    // Text at 200% through the page's own style object (no style element, so the policy holds).
    await page.evaluate((zoom) => {
      document.documentElement.style.fontSize = zoom;
    }, TEXT_ZOOM);
    await page.waitForTimeout(100);
    const seen = await measure(page);
    expect(seen.wide, `${pattern}: wider than the screen`).toEqual([]);
    expect(seen.scrollWidth, `${pattern}: the page scrolls sideways`).toBeLessThanOrEqual(
      seen.clientWidth + 1,
    );
    for (const table of seen.tables) {
      expect(["auto", "scroll"]).toContain(table.overflow);
      expect(table.right).toBeLessThanOrEqual(seen.clientWidth + 1);
    }
    expect(smallTargets(seen.targets as MeasuredTarget[]), `${pattern}: small targets`).toEqual([]);
  });
}

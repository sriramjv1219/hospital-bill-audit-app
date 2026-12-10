// The letter page's `checkWording` chunk size (findings-report plan Step 22; NFR11.2, R-16). On the
// production build, the check records every script the letter page loads, finds the chunk holding
// `CHECK_WORDING_CHUNK_MARKER`, and gzips the scripts with and without it using Node `zlib` at the
// default level 6. The difference must be at most 15 KB. Until family-ui builds the letter page, it
// reports "letter page not built yet" and passes; the module's own size is already checked by
// `tests/unit/findings-report/size/checkWordingBundle.test.ts`.
import { gzipSync } from "node:zlib";
import { expect, test } from "@playwright/test";
import { CHECK_WORDING_CHUNK_MARKER } from "@/units/findings-report/checkWording";

/** The letter page family-ui will build (functional-spec section 14, letters). */
const LETTER_PAGE = "/letters/billing-query-list";
/** zlib's default compression level, stated so the measurement is reproducible. */
const GZIP_LEVEL = 6;
/** The budget for the chunk's compressed contribution (NFR11.2). */
const BUDGET_BYTES = 15 * 1024;

const gzipped = (texts: readonly string[]) =>
  texts.reduce((sum, text) => sum + gzipSync(text, { level: GZIP_LEVEL }).byteLength, 0);

test("the checkWording chunk adds at most 15 KB gzipped to the letter page", async ({ page }) => {
  const scripts: string[] = [];
  page.on("response", async (response) => {
    if (response.request().resourceType() !== "script" || !response.ok()) return;
    scripts.push(await response.text().catch(() => ""));
  });

  const response = await page.goto(LETTER_PAGE);
  if (response === null || response.status() === 404) {
    test.info().annotations.push({ type: "pending", description: "letter page not built yet" });
    console.log("letter page not built yet");
    return;
  }
  expect(response.status()).toBe(200);
  await page.waitForLoadState("networkidle");

  const withChunk = scripts.filter((text) => text.length > 0);
  const withoutChunk = withChunk.filter((text) => !text.includes(CHECK_WORDING_CHUNK_MARKER));
  expect(withoutChunk.length).toBeLessThan(withChunk.length);
  const delta = gzipped(withChunk) - gzipped(withoutChunk);
  test.info().annotations.push({
    type: "size",
    description: `checkWording adds ${delta} bytes gzipped (level ${GZIP_LEVEL})`,
  });
  expect(delta).toBeLessThanOrEqual(BUDGET_BYTES);
});

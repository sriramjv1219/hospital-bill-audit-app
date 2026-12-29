// family-ui code generation Step 22 (W2, W3; US1.4 to US1.7; BR1.3, BR1.9; S2, S3): M2 end to end.
// Phone project only. No file is uploaded.
import { expect, test } from "@playwright/test";
import { TEXT } from "@/text/catalogue";
import { BASE_URL, sessionFoldersLeft, startSession } from "../skeleton/helpers";

const OWN = { Origin: BASE_URL };

test.afterEach(async ({ page }) => {
  await page.request.delete("/api/session", { headers: OWN });
  expect(await sessionFoldersLeft()).toEqual([]);
});

test("M2 is reached only from M1 in this tab (BR1.9)", async ({ page }) => {
  await page.goto("/consent");
  await expect(page).toHaveURL(`${BASE_URL}/`);
  await expect(page.getByTestId("start-start")).toBeVisible();
});

test("Continue is never disabled: missing items show their text and focus moves", async ({
  page,
}) => {
  await startSession(page);
  const go = page.getByTestId("consent-continue");
  await expect(go).toBeEnabled();
  await go.click();
  await expect(page.getByTestId("consent-announce")).toHaveText(
    TEXT["family.consent.need-whose-bill"],
  );
  await expect(page.getByTestId("consent-whose-self")).toBeFocused();
});

test("S2: everything but consent shows the declined view with Go back and Leave", async ({
  page,
}) => {
  await startSession(page);
  await page.getByTestId("consent-whose-self").check();
  await page.getByTestId("consent-authorised").check();
  await page.getByTestId("consent-continue").click();
  await expect(page.getByTestId("consent-declined")).toBeVisible();
  await page.getByTestId("consent-go-back").click();
  await expect(page.getByTestId("consent-form")).toBeVisible();
  await page.getByTestId("consent-continue").click();
  await page.getByTestId("consent-leave").click();
  await expect(page.getByTestId("consent-left")).toHaveText(TEXT["family.start.left"]);
});

test("S3: an authorised representative for a patient who has passed away", async ({ page }) => {
  await startSession(page);
  await page.getByTestId("consent-whose-authorised-representative").check();
  await page.getByTestId("consent-minor-no").check();
  await page.getByTestId("consent-adult-patient-has-passed-away").check();
  await expect(page.getByTestId("consent-sorry")).toHaveText(TEXT["family.consent.sorry"]);
  await page.getByTestId("consent-authorised").check();
  await page.getByTestId("consent-agree").check();
  const declared = page.waitForRequest((r) => r.url().endsWith("/api/declaration"));
  await page.getByTestId("consent-continue").click();
  expect((await declared).postDataJSON()).toEqual({
    relationship: "authorised-representative",
    authorisedToShare: true,
    patientIsMinor: false,
    adultDeclaration: "patient-has-passed-away",
  });
  await expect(page).toHaveURL(/\/upload$/);
});

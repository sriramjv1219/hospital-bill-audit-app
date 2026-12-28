// session-privacy's gates and answer lock end to end (code-generation Step 29; BR2.2, BR2.4,
// BR4.1; CN-SP5, CN-SP6; S2, S6, S7). Synthetic fixtures only.
import { expect, test } from "@playwright/test";
import { TEXT, TEXT_VERSIONS } from "@/text/catalogue";
import {
  BASE_URL,
  passStartScreen,
  READABLE_FIXTURE,
  sessionCookie,
  sessionFoldersLeft,
} from "../skeleton/helpers";

const CONSENT = {
  noticeShown: true,
  processingConsent: true,
  noticeVersion: TEXT_VERSIONS.notice,
  consentWordingVersion: TEXT_VERSIONS.consentWording,
};
const ORIGIN = { Origin: BASE_URL };

const announceBody = {
  fileName: "bill.pdf",
  sizeBytes: 1000,
  sha256: "0".repeat(64),
  mediaType: "application/pdf",
  groupingKey: "g1",
};

test.afterEach(async ({ page }) => {
  await page.request.delete("/api/session", { headers: ORIGIN });
  expect(await sessionFoldersLeft()).toEqual([]);
});

test("S2: a direct upload without consent is refused with 403 GATE_NOT_PASSED", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page.getByTestId("start-continue")).toBeEnabled();
  await page.request.put("/api/case/bill-stage", {
    headers: ORIGIN,
    data: { billStage: "at-discharge" },
  });
  const announced = await page.request.post("/api/uploads", {
    headers: ORIGIN,
    data: announceBody,
  });
  expect(announced.status()).toBe(403);
  expect((await announced.json()).code).toBe("GATE_NOT_PASSED");
});

test("S6: a decline keeps the gate closed; consenting afterwards opens it", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByTestId("start-continue")).toBeEnabled();
  const declined = await page.request.post("/api/consent", {
    headers: ORIGIN,
    data: { ...CONSENT, processingConsent: false },
  });
  expect(declined.status()).toBe(204);
  const declared = await page.request.post("/api/declaration", {
    headers: ORIGIN,
    data: { relationship: "self", authorisedToShare: true },
  });
  expect(declared.status()).toBe(403);
  expect(
    (await page.request.post("/api/consent", { headers: ORIGIN, data: CONSENT })).status(),
  ).toBe(204);
  const again = await page.request.post("/api/declaration", {
    headers: ORIGIN,
    data: { relationship: "self", authorisedToShare: true },
  });
  expect(again.status()).toBe(204);
});

test("S7: the first chunk locks the answers; a later change is refused with 409", async ({
  page,
}) => {
  await passStartScreen(page);
  await page.getByTestId("upload-file-input").setInputFiles(READABLE_FIXTURE);
  await page.getByTestId("upload-send").click();
  await expect(page.getByTestId("upload-row-state")).toHaveText("Uploaded");
  const cookie = await sessionCookie(page);
  const changed = await page.request.post("/api/declaration", {
    headers: { ...ORIGIN, Cookie: `hbc_session=${cookie}` },
    data: {
      relationship: "parent",
      authorisedToShare: true,
      patientIsMinor: false,
      adultDeclaration: "patient-agrees",
    },
  });
  expect(changed.status()).toBe(409);
  expect((await changed.json()).code).toBe("ANSWERS_LOCKED");
});

test("a change on the start screen after the lock shows the lock message", async ({ page }) => {
  await passStartScreen(page);
  await page.getByTestId("upload-file-input").setInputFiles(READABLE_FIXTURE);
  await page.getByTestId("upload-send").click();
  await expect(page.getByTestId("upload-row-state")).toHaveText("Uploaded");
  await page.goto("/");
  await expect(page.getByTestId("start-continue")).toBeEnabled();
  await page.getByTestId("start-notice-shown").check();
  await page.getByTestId("start-processing-consent").check();
  await page.getByTestId("start-authorised").check();
  await page.getByTestId("start-continue").click();
  await expect(page.getByTestId("start-errors")).toContainText(TEXT["error.answers-locked"]);
  await expect(page).not.toHaveURL(/\/upload$/);
});

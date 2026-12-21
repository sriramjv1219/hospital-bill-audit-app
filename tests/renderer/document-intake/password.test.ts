// Protected PDFs in both forms (document-intake code-generation Step 16; BR5.1, NFR4.3): the right
// password unlocks and cuts, a wrong one answers `wrong-password`, none answers `encrypted`, and an
// owner-password-only PDF opens with no password. No part is kept for a refused file, and the
// password is never in what the renderer answers. Synthetic passwords only.
import {
  activeContentPdf,
  encryptPdf,
  ROUTE_OWNER_PASSWORD,
  ROUTE_USER_PASSWORD,
  textPdf,
} from "@/scripts/document-intake/make-fixtures";
import { cut, describeForms, keysBesidesOriginal, pdfTexts } from "./intakeHarness";

jest.setTimeout(300_000);

describeForms("protected PDFs", (form) => {
  let userProtected: Uint8Array;
  let ownerOnly: Uint8Array;
  beforeAll(async () => {
    userProtected = await encryptPdf(textPdf(3), ROUTE_USER_PASSWORD, ROUTE_OWNER_PASSWORD);
    ownerOnly = await encryptPdf(textPdf(2), "", ROUTE_OWNER_PASSWORD);
  });

  it("unlocks with the right user password and cuts every page", async () => {
    const { answer, parts } = await cut(form.transport(), userProtected, {
      password: ROUTE_USER_PASSWORD,
    });
    expect(answer.outcome).toMatchObject({ kind: "ok", pageCount: 3, encrypted: true });
    expect(pdfTexts(parts).map((p) => p.pages)).toEqual([1, 1, 1]);
    for (const part of parts)
      expect(Buffer.from(part).includes(Buffer.from(ROUTE_USER_PASSWORD))).toBe(false);
  });

  it("unlocks with the owner password too", async () => {
    const { answer } = await cut(form.transport(), userProtected, {
      password: ROUTE_OWNER_PASSWORD,
    });
    expect(answer.outcome).toMatchObject({ kind: "ok", pageCount: 3 });
  });

  it("answers wrong-password for a wrong one and keeps no part", async () => {
    const { answer, store } = await cut(form.transport(), userProtected, {
      password: "synthetic-wrong",
    });
    expect(answer.outcome).toEqual({ kind: "wrong-password" });
    expect(keysBesidesOriginal(store)).toEqual([]);
  });

  it("answers encrypted when no password is sent, in both modes", async () => {
    for (const mode of ["intake-cut", "intake-inspect"] as const) {
      const { answer } = await cut(form.transport(), userProtected, { mode });
      expect(answer.outcome).toEqual({ kind: "encrypted" });
    }
  });

  it("opens an owner-password-only PDF with no password (NFR4.3)", async () => {
    const { answer, parts } = await cut(form.transport(), ownerOnly);
    expect(answer.outcome).toMatchObject({ kind: "ok", pageCount: 2, encrypted: true });
    expect(parts).toHaveLength(2);
  });

  it("cleans an unlocked file like any other", async () => {
    const locked = await encryptPdf(activeContentPdf(), ROUTE_USER_PASSWORD, ROUTE_OWNER_PASSWORD);
    const { parts } = await cut(form.transport(), locked, { password: ROUTE_USER_PASSWORD });
    expect(parts).toHaveLength(2);
    for (const part of parts)
      expect(Buffer.from(part).toString("latin1")).not.toContain("/JavaScript");
  });
});

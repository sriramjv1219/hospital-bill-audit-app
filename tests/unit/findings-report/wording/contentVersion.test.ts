// Content version (findings-report plan Step 10; TS-3, NFR17.3): the catalogue digest is stored
// with `CONTENT_VERSION`, and this test fails when the wording changes but the version does not.
import { outcomesDigest } from "@/units/findings-report/ids/outcomesDigest";
import {
  CATALOGUE_DIGEST,
  CONTENT_VERSION,
  catalogueContent,
} from "@/units/findings-report/wording/contentVersion";

describe("content version (TS-3)", () => {
  it("matches the stored digest of the catalogue; change CONTENT_VERSION with the wording", async () => {
    expect({ version: CONTENT_VERSION, digest: await outcomesDigest(catalogueContent()) }).toEqual({
      version: CONTENT_VERSION,
      digest: CATALOGUE_DIGEST,
    });
  });

  it("has a version in the text-YYYY.MM.N form", () => {
    expect(CONTENT_VERSION).toMatch(/^text-\d{4}\.\d{2}\.\d+$/);
  });

  it("captures function-valued texts by their source, so a change inside one is seen", () => {
    const content = JSON.stringify(catalogueContent());
    expect(content).toContain("Other things you may ask about");
    expect(content).toContain("Expect a reply within");
  });

  it("changes the digest when any one text changes", async () => {
    const base = catalogueContent() as { guidance: { text: string }[] };
    const changed = { ...base, guidance: [{ ...base.guidance[0], text: "changed" }] };
    expect(await outcomesDigest(changed)).not.toBe(await outcomesDigest(base));
  });
});

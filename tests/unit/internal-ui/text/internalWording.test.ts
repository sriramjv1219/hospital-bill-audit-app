// internal-ui wording guard (US5.10, this unit's part; BR6.4; NFR17.1; AC5.10.1, AC5.10.4,
// AC5.10.5; code-generation Steps 17 and 45, Q5): every internal catalogue entry and the support
// material pass findings-report's wording check (no accusing word, no withholding phrase), and no
// internal text carries an advertisement or a referral link.
import { readFileSync } from "node:fs";
import path from "node:path";
import { checkWording } from "@/units/findings-report/checkWording";
import { TEXT } from "@/text/catalogue";

const internalEntries = Object.entries(TEXT).filter(([k]) => k.startsWith("internal."));
const supportMaterial = readFileSync(path.join(process.cwd(), "text/support-material.md"), "utf8");
const supportLines = supportMaterial.split("\n").filter((l) => l.trim() !== "");

describe("the internal wording guard", () => {
  it("covers the internal entries and the support material", () => {
    expect(internalEntries.length).toBeGreaterThan(300);
    expect(supportLines.length).toBeGreaterThan(5);
  });

  it("passes every internal catalogue entry through the wording check", () => {
    const failing = internalEntries.filter(([, value]) => !checkWording(value).passes);
    expect(failing).toEqual([]);
  });

  it("passes every line of the support material through the wording check", () => {
    const failing = supportLines.filter((line) => !checkWording(line).passes);
    expect(failing).toEqual([]);
  });

  it("has no advertisement, sponsor or referral wording, and no link in the support material", () => {
    const advert =
      /\b(sponsored|advertisement|promo code|referral|refer a friend|affiliate|discount code)\b/i;
    expect(internalEntries.filter(([, v]) => advert.test(v))).toEqual([]);
    expect(supportMaterial).not.toMatch(advert);
    expect(supportMaterial).not.toMatch(/https?:\/\/|\]\(/);
  });

  it("the check itself refuses an accusing sentence (the guard is live, not a no-op)", () => {
    expect(checkWording("The hospital committed fraud on this bill.").passes).toBe(false);
  });
});

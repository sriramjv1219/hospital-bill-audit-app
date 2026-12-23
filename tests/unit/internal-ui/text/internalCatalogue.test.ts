// internal-ui code-generation Step 17 (NFR13.1): every new internal screen string is in the
// catalogue, is plain text, and is used; every catalogue key the unit names exists.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { NAV_AREAS } from "@/units/internal-ui/shell/navItems";
import { hasText, TEXT } from "@/text/catalogue";

const ROOTS = ["units/internal-ui", "app/internal"];
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? files(full) : /\.tsx?$/.test(name) ? [full] : [];
  });
const source = ROOTS.flatMap((r) => files(path.join(process.cwd(), r)))
  .map((f) => readFileSync(f, "utf8"))
  .join("\n");
const internalKeys = Object.keys(TEXT).filter((k) => k.startsWith("internal."));

describe("internal catalogue entries", () => {
  it("has the internal entries", () => {
    expect(internalKeys.length).toBeGreaterThanOrEqual(70);
  });

  it("names only keys that exist", () => {
    const named = [...source.matchAll(/"(internal\.[a-z0-9.-]+)"/g)].map((m) => m[1]!);
    expect(named.length).toBeGreaterThan(30);
    expect(named.filter((k) => !hasText(k))).toEqual([]);
  });

  it("uses every entry, directly, through the navigation or as a state word", () => {
    const navKeys = new Set(NAV_AREAS.flatMap((a) => [a.area, ...a.items.map((i) => i.text)]));
    const unused = internalKeys.filter(
      (k) =>
        !source.includes(`"${k}"`) &&
        !navKeys.has(k as never) &&
        !k.startsWith("internal.state.") &&
        // Shown by the Group 2 step-up return (W3 step 4); kept now so the text is reviewed once.
        k !== "internal.step-up.confirmed" &&
        k !== "internal.session-ended" &&
        k !== "internal.sign-in-again" &&
        k !== "internal.reference",
    );
    expect(unused).toEqual([]);
  });

  it("is plain text with no markup, links or server reasons", () => {
    for (const key of internalKeys) {
      const value = TEXT[key as keyof typeof TEXT];
      expect(value).not.toMatch(/[<>]|https?:|\{|\}/);
      expect(value.trim()).toBe(value);
    }
  });

  it("never says which part of a sign-in failed", () => {
    expect(TEXT["internal.sign-in.failed"]).not.toMatch(/password|code is wrong|passkey/i);
  });
});

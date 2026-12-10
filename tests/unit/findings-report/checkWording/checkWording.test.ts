// checkWording (findings-report plan Step 10; W7, BR12.6, TS-9; NFR7.5, NFR11.2): pure, one
// pass, positions in the original text, and no network or storage touched. Synthetic text only.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkWording } from "@/units/findings-report/checkWording";

describe("checkWording (W7)", () => {
  it("finds S12 'this is a scam' as a banned term with its position", () => {
    expect(checkWording("this is a scam")).toEqual({
      passes: false,
      problems: [{ kind: "banned-term", term: "scam", start: 10, end: 14 }],
    });
  });

  it("finds a withholding phrase with its position in the original text", () => {
    const text = "Please DON’T  PAY now";
    const result = checkWording(text);
    expect(result.passes).toBe(false);
    expect(result.problems).toEqual([
      { kind: "withholding-phrase", term: "DON’T  PAY", start: 7, end: 17 },
    ]);
    expect(text.slice(7, 17)).toBe("DON’T  PAY");
  });

  it("keeps original positions when hidden or full-width characters come first", () => {
    const text = "​​Ａ scam";
    const [p] = checkWording(text).problems;
    expect(text.slice(p.start, p.end)).toBe("scam");
  });

  it("passes clean text", () => {
    expect(checkWording("Please explain why gloves appear twice on 12 March.")).toEqual({
      passes: true,
      problems: [],
    });
    expect(checkWording("")).toEqual({ passes: true, problems: [] });
  });

  it("finds several problems in order", () => {
    const kinds = checkWording("Fraud! Do not pay. Cheating.").problems.map((p) => p.kind);
    expect(kinds).toEqual(["banned-term", "withholding-phrase", "banned-term"]);
  });

  it("checks text in linear time (ratio test, not wall-clock)", () => {
    const unit = "do do not not pa withh refus scamscam d​o ";
    const time = (n: number) => {
      const text = unit.repeat(Math.ceil(n / unit.length)).slice(0, n);
      let best = Number.POSITIVE_INFINITY;
      for (let run = 0; run < 5; run += 1) {
        const start = performance.now();
        for (let i = 0; i < 5; i += 1) checkWording(text);
        best = Math.min(best, performance.now() - start);
      }
      return Math.max(best, 0.05);
    };
    time(5_000); // warm up
    const small = time(5_000);
    const large = time(50_000);
    // Ten times the text: linear is about 10; quadratic would be about 100.
    expect(large / small).toBeLessThan(30);
  });

  describe("touches no network or storage API", () => {
    const names = ["fetch", "localStorage", "sessionStorage", "indexedDB", "XMLHttpRequest"];
    const saved = new Map<string, PropertyDescriptor | undefined>();

    beforeAll(() => {
      for (const name of names) {
        saved.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
        Object.defineProperty(globalThis, name, {
          configurable: true,
          get() {
            throw new Error(`${name} touched`);
          },
        });
      }
    });

    afterAll(() => {
      for (const name of names) {
        const d = saved.get(name);
        if (d) Object.defineProperty(globalThis, name, d);
        else delete (globalThis as Record<string, unknown>)[name];
      }
    });

    it("runs with every network and storage API replaced by a throwing stub", () => {
      expect(() => checkWording("this is a scam, do not pay")).not.toThrow();
      expect(checkWording("this is a scam").passes).toBe(false);
    });
  });

  it("imports only the wording rules and has no server-only marker (TS-9)", () => {
    const source = readFileSync(
      join(process.cwd(), "units/findings-report/checkWording/index.ts"),
      "utf8",
    );
    const imports = [...source.matchAll(/from\s+"([^"]+)"|import\s+"([^"]+)"/g)].map(
      (m) => m[1] ?? m[2],
    );
    expect(imports).toEqual(["@/units/findings-report/wording/wordingRules"]);
    const rules = readFileSync(
      join(process.cwd(), "units/findings-report/wording/wordingRules.ts"),
      "utf8",
    );
    expect(rules).not.toMatch(/^\s*import\s/m);
  });
});

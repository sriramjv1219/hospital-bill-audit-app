// The WordingGuard and template rendering (findings-report plan Step 10; BR12.1 to BR12.5;
// NFR7.5, NFR17.3). Synthetic text only.
import { clip, neutralToken, render } from "@/units/findings-report/guard/render";
import { guardText, needsHedge, passesGuard } from "@/units/findings-report/guard/wordingGuard";
import { BANNED_WORD_STARTS } from "@/units/findings-report/wording/wordingRules";

const kinds = (text: string, context = {}) => guardText(text, context).map((p) => p.kind);

describe("banned words at a word start (BR12.1)", () => {
  it.each(BANNED_WORD_STARTS.map((w) => [w]))("finds %s in any case and with an ending", (word) => {
    expect(kinds(`This looks like ${word}.`)).toEqual(["banned-term"]);
    expect(kinds(`This looks like ${word.toUpperCase()}.`)).toEqual(["banned-term"]);
    expect(kinds(`${word[0].toUpperCase()}${word.slice(1)}ulent charges`)).toEqual(["banned-term"]);
  });

  it("finds NFKC-equivalent and hidden forms", () => {
    expect(kinds("ＦＲＡＵＤ")).toEqual(["banned-term"]); // full-width letters
    expect(kinds("sc​am")).toEqual(["banned-term"]); // zero-width space
    expect(kinds("ch­eat")).toEqual(["banned-term"]); // soft hyphen
    expect(kinds("ﬁne scam")).toEqual(["banned-term"]); // ligature before it
  });

  it("does not match inside a longer word", () => {
    expect(kinds("They may defraud nobody; a rescam is not a word.")).toEqual([]);
    expect(kinds("unillegally")).toEqual([]);
  });
});

describe("withholding phrases (BR12.2)", () => {
  it.each([
    "Do not pay the bill",
    "DON'T PAY yet",
    "don’t pay yet",
    "dont pay yet",
    "You may refuse to pay",
    "withholding payment",
    "withhold the payments",
    "stop  payment",
    "no need to pay",
  ])("finds %p", (text) => {
    expect(kinds(text)).toEqual(["withholding-phrase"]);
  });

  it("does not match a longer word after the phrase", () => {
    expect(kinds("do not payout")).toEqual([]);
    expect(kinds("You can pay and still ask.")).toEqual([]);
  });
});

describe("hedging (BR12.3)", () => {
  it("requires a hedge for Worth asking and for anything not high confidence", () => {
    expect(needsHedge("worth-asking", "high")).toBe(true);
    expect(needsHedge("likely-error", "medium")).toBe(true);
    expect(needsHedge("likely-error", "low")).toBe(true);
    expect(needsHedge("likely-error", "high")).toBe(false);
    expect(needsHedge("explained", undefined)).toBe(false);
  });

  it("reports a missing hedge only where the text must hedge", () => {
    const flat = "The charge is twice the rate.";
    const ctx = { findingClass: "worth-asking", confidence: "high", mustHedge: true } as const;
    expect(kinds(flat, ctx)).toEqual(["missing-hedge"]);
    expect(kinds(flat, { ...ctx, findingClass: "likely-error" })).toEqual([]);
    expect(kinds(flat, { ...ctx, mustHedge: false })).toEqual([]);
    expect(kinds("The charge appears to be twice the rate.", ctx)).toEqual([]);
    expect(kinds("We could not find a price to compare with.", ctx)).toEqual([]);
  });

  it("does not take a longer word as a hedge", () => {
    const ctx = { findingClass: "worth-asking", mustHedge: true } as const;
    expect(kinds("Maybe the charge is twice the rate.", ctx)).toEqual(["missing-hedge"]);
  });
});

describe("citations (BR12.4)", () => {
  it("reports a text that does not cite its location", () => {
    expect(kinds("The charge appears twice.", { citation: "[location]" })).toEqual([
      "missing-citation",
    ]);
    expect(passesGuard("[location]: the charge appears twice.", { citation: "[location]" })).toBe(
      true,
    );
  });

  it("reports every problem together", () => {
    expect(
      kinds("This is a scam, do not pay.", {
        findingClass: "worth-asking",
        mustHedge: true,
        citation: "[location]",
      }),
    ).toEqual(["banned-term", "withholding-phrase", "missing-hedge", "missing-citation"]);
  });
});

describe("render (TS-1; BR12.5)", () => {
  it("fills slots and facts, and puts neutral tokens for bill-quoted slots in the check text", () => {
    const out = render(
      [
        { slot: "location" },
        ": ",
        { slot: "description" },
        " at ",
        { slot: "amount" },
        " ",
        { fact: "days" },
      ],
      {
        slots: { location: "Bill 1, page 2, line 3", description: "Scam kit", amount: "₹100" },
        facts: { days: "3 days" },
      },
    );
    expect(out.text).toBe("Bill 1, page 2, line 3: Scam kit at ₹100 3 days");
    expect(out.checkText).toBe("[location]: [description] at ₹100 3 days");
    expect(out.missing).toEqual([]);
    // The bill's own words never fail the guard (BR12.1).
    expect(guardText(out.checkText)).toEqual([]);
    expect(neutralToken("hospital")).toBe("[hospital]");
  });

  it("lists slots and facts with no value", () => {
    const out = render([{ slot: "amount" }, " ", { fact: "days" }], { slots: {} });
    expect(out.missing).toEqual(["amount", "days"]);
  });

  it("clips bill text at a character boundary", () => {
    expect(clip("abcdef", 10)).toBe("abcdef");
    expect(clip("abcdef", 4)).toBe("abc…");
    expect(clip("😀😀😀😀", 3)).toBe("😀😀…");
  });
});

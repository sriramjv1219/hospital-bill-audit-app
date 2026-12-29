// family-ui code generation Step 40 (W20 steps 2 and 3; US5.4; NFR11.7, NFR13.1; BR7.3; S18): the
// step function writes one A4 page per step and yields between steps; a long block is split at
// the page break; the report and letters read back with pdf.js in reading order, with ₹ drawn by
// our own glyph and copied back as ₹, markup drawn as text, and "?" for a character outside the
// set. Synthetic reports only.
import { TEXT } from "@/text/catalogue";
import { buildLetterPdf, buildReportPdf, PdfBuildStopped, runSteps } from "@/units/family-ui/pdf";
import { layoutSteps, reportBlocks, type Block } from "@/units/family-ui/pdf/steps";
import { joinParts } from "@/units/family-ui/pdf/writer";
import { finding, fullReport, letter } from "../../../fixtures/synthetic/family-ui/reports";
import { allText, bytesOf, latin1, pageText, PDF_READ_TIMEOUT_MS, readPdfs } from "./pdfHarness";

const noYield = () => Promise.resolve();
const lines = (n: number, prefix = "Synthetic line"): Block[] =>
  Array.from({ length: n }, (_, i) => ({ kind: "text", text: `${prefix} ${i + 1} (made up)` }));

describe("one page per step", () => {
  it("writes exactly one page on each step until the blocks are placed", () => {
    const steps = layoutSteps("Synthetic", lines(200));
    let calls = 0;
    let more = true;
    while (more) {
      const before = steps.pageCount;
      more = steps.step();
      calls += 1;
      expect(steps.pageCount).toBe(before + 1);
    }
    expect(calls).toBe(steps.pageCount);
    expect(steps.pageCount).toBeGreaterThan(3);
    expect(steps.step()).toBe(false);
  });

  it("writes one page for no content at all", () => {
    const steps = layoutSteps("Empty", []);
    expect(steps.step()).toBe(false);
    expect(steps.pageCount).toBe(1);
  });

  it("yields to the browser between steps, not after the last", async () => {
    const yieldFn = jest.fn(noYield);
    const steps = layoutSteps("Synthetic", lines(200));
    await runSteps(steps, { yieldFn });
    expect(yieldFn).toHaveBeenCalledTimes(steps.pageCount - 1);
  });

  it("stops at once when the build is stopped, and a stopped report build throws", async () => {
    const control = new AbortController();
    const steps = layoutSteps("Synthetic", lines(200));
    const yieldFn = jest.fn(async () => control.abort());
    await expect(runSteps(steps, { yieldFn, signal: control.signal })).rejects.toBeInstanceOf(
      PdfBuildStopped,
    );
    expect(steps.pageCount).toBe(1);
    const stopped = new AbortController();
    stopped.abort();
    await expect(
      buildReportPdf(fullReport(), { signal: stopped.signal, yieldFn: noYield }),
    ).rejects.toBeInstanceOf(PdfBuildStopped);
  });

  it(
    "splits a block that runs over the page break and keeps every line, in order",
    async () => {
      const long = Array.from({ length: 900 }, (_, i) => `word${i}`).join(" ");
      const steps = layoutSteps("Synthetic", [{ kind: "text", text: long }]);
      await runSteps(steps, { yieldFn: noYield });
      expect(steps.pageCount).toBeGreaterThan(1);
      const [read] = readPdfs([joinParts(steps.finish())]);
      const words = allText(read!)
        .replace(/Page \d+ of ?\d+/g, "")
        .split(/\s+/)
        .filter(Boolean);
      expect(words).toEqual(long.split(" "));
    },
    PDF_READ_TIMEOUT_MS,
  );

  it("keeps a heading with the first line after it", () => {
    // 41 lines leave room for one more line of text but not for a heading and its first line,
    // so the heading moves to page 2 with its text.
    expect(layoutSteps("Control", lines(42)).step()).toBe(false);
    const blocks: Block[] = [
      ...lines(41),
      { kind: "heading", text: "Kept heading" },
      { kind: "text", text: "Its first line" },
    ];
    const steps = layoutSteps("Synthetic", blocks);
    steps.step();
    const firstPage = latin1(joinParts(steps.finish()));
    const heading = firstPage.indexOf("(Kept heading)");
    expect(heading).toBeGreaterThan(firstPage.indexOf("(Page 1 of"));
    expect(heading).toBeLessThan(firstPage.indexOf("(Page 2 of"));
  });
});

describe("the report as a PDF reader sees it", () => {
  const RUPEE_REPORT = fullReport({
    findings: [
      finding(1, { plainName: "Room rent charged twice", amountText: "₹1,20,000" }),
      finding(2, {
        classText: "Worth asking",
        plainName: `<script>window.__x=1</script><img src=x onerror="y"> & GLOVES`,
      }),
      finding(3, { plainName: "Medicine देव line (made up)" }),
    ],
  });

  let text = "";
  let pages: string[] = [];
  let raw = "";
  let fonts: string[] = [];
  beforeAll(async () => {
    const bytes = await bytesOf(await buildReportPdf(RUPEE_REPORT, { yieldFn: noYield }));
    raw = latin1(bytes);
    const [read] = readPdfs([bytes]);
    text = allText(read!);
    pages = read!.items.map((_, i) => pageText(read!, i));
    fonts = read!.items.flat().map((i) => `${i.str}|${i.font}`);
  }, PDF_READ_TIMEOUT_MS);

  it("S18: draws ₹1,20,000 with our ₹ glyph and Helvetica figures, copied back as ₹1,20,000", () => {
    expect(text).toContain("₹1,20,000");
    expect(text).not.toContain("?1,20,000");
    // The sign is its own font's item; the figures are Helvetica.
    expect(fonts.some((f) => f.startsWith("₹|"))).toBe(true);
    expect(raw).toMatch(/\/F3 [\d.]+ Tf \(\\001\) Tj \/F1 [\d.]+ Tf \(1,20,000/);
  });

  it("puts the Billing Desk Summary alone on page 1, then the report from page 2", () => {
    expect(pages[0]).toContain("Points for the billing desk");
    expect(pages[0]).toContain(TEXT["family.desk.please-correct"]);
    expect(pages[0]).not.toContain(TEXT["family.report.heading"]);
    expect(pages[1]!.startsWith(TEXT["family.report.heading"])).toBe(true);
  });

  it("is selectable text in reading order", () => {
    const order = [
      "Points for the billing desk",
      TEXT["family.report.summary"],
      TEXT["family.report.top-three"],
      TEXT["family.report.breakdown"],
      TEXT["family.report.limitations"],
      TEXT["family.report.findings"],
      "Room rent charged twice",
      TEXT["family.report.appendix"],
      TEXT["family.report.checks"],
      TEXT["family.report.jump.next-steps"],
      TEXT["family.report.no-contact"],
      TEXT["family.pdf.checklist-heading"],
      TEXT["family.report.disclaimers"],
      "syn-rules-1",
    ];
    // Each piece is found after the one before it.
    let from = 0;
    for (const piece of order) {
      const at = text.indexOf(piece, from);
      expect({ piece, found: at >= 0 }).toEqual({ piece, found: true });
      from = at + piece.length;
    }
  });

  it("writes markup in report text as text, and nothing runs", () => {
    expect(text).toContain(`<script>window.__x=1</script><img src=x onerror="y"> & GLOVES`);
    expect(raw).toContain("<script>window.__x=1</script><img");
    expect(raw).not.toMatch(/\/JavaScript|\/JS\b|\/OpenAction|\/AA\b|\/URI/);
  });

  it("draws a character outside the set as ?", () => {
    expect(text).toContain("Medicine ??? line (made up)");
  });

  it("says no point was chosen when the checklist is empty", () => {
    expect(text).toContain(TEXT["family.pdf.nothing-chosen"]);
  });

  it("numbers every page as Page n of the total", () => {
    pages.forEach((page, i) =>
      expect(page).toMatch(new RegExp(`Page ${i + 1} of ?${pages.length}\\s*$`)),
    );
  });
});

describe("what the report PDF includes", () => {
  it(
    "lists the chosen points, the dispute pack with the family's edited letter, and the versions",
    async () => {
      const report = {
        ...fullReport(),
        checklist: {
          items: [
            {
              findingId: finding(1).findingId,
              plainName: "Synthetic finding 1",
              amountText: "₹4,000",
            },
          ],
        },
      };
      const pack = {
        evidenceIndex: [finding(1).evidence[0]!],
        letters: [letter("billing-query-list")],
        ladder: report.nextSteps.ladder,
      };
      const blob = await buildReportPdf(report, {
        disputePack: pack,
        editedLetters: { "billing-query-list": "Dear desk,\nMy own edited words (made up)." },
        yieldFn: noYield,
      });
      const [read] = readPdfs([await bytesOf(blob)]);
      const text = allText(read!);
      expect(text).toContain("Synthetic finding 1 — ₹4,000");
      expect(text).not.toContain(TEXT["family.pdf.nothing-chosen"]);
      expect(text).toContain(TEXT["family.pdf.dispute-pack"]);
      expect(text).toContain("My own edited words (made up).");
      expect(text).not.toContain("Please explain the room charges (made up).");
      expect(text).toContain("syn-ref-1");
      expect(text).toContain("syn-text-1");
    },
    PDF_READ_TIMEOUT_MS,
  );

  it("leaves the dispute pack out unless it is given", () => {
    const blocks = reportBlocks(fullReport());
    expect(blocks.some((b) => "text" in b && b.text === TEXT["family.pdf.dispute-pack"])).toBe(
      false,
    );
  });

  it("names a part that is still checking rather than drawing it half-empty", () => {
    const blocks = reportBlocks(fullReport({ stillChecking: ["checks"] }));
    const checksAt = blocks.findIndex(
      (b) => "text" in b && b.text === TEXT["family.report.checks"],
    );
    expect(blocks[checksAt + 1]).toEqual({
      kind: "text",
      text: TEXT["family.report.still-checking"],
    });
  });
});

describe("a letter as a PDF", () => {
  it(
    "has the title, the family's edited body and the disclaimer below it",
    async () => {
      const blob = await buildLetterPdf(letter(), "Dear desk,\n\nEdited ₹500 line (made up).", {
        yieldFn: noYield,
      });
      expect(blob.type).toBe("application/pdf");
      const [read] = readPdfs([await bytesOf(blob)]);
      const text = allText(read!);
      expect(text.indexOf("Questions for the billing desk")).toBe(0);
      expect(text).toContain("Edited ₹500 line (made up).");
      expect(text).not.toContain("Please explain the room charges");
      expect(text.indexOf("This letter was prepared")).toBeGreaterThan(text.indexOf("Edited"));
    },
    PDF_READ_TIMEOUT_MS,
  );

  it(
    "uses the generated body when the family did not edit it",
    async () => {
      const [read] = readPdfs([await bytesOf(await buildLetterPdf(letter(), undefined))]);
      expect(allText(read!)).toContain("Please explain the room charges (made up).");
    },
    PDF_READ_TIMEOUT_MS,
  );
});

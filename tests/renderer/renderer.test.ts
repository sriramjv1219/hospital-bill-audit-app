// Step 16: the renderer bundle (pdfjs-dist + @napi-rs/canvas) through the child-process transport:
// PNG only, within 4,000 pixels; check mode reports page count and flags; crafted PDFs render
// without running anything or are refused in check mode. Synthetic PDFs only.
import {
  embeddedFilePdf,
  embeddedFontPdf,
  encryptedPdf,
  javascriptPdf,
  launchActionPdf,
  memoryBombPdf,
  multiPagePdf,
  onePagePdf,
  slowPagePdf,
  syntheticPng,
  xfaPdf,
} from "@/scripts/test-set-quality/fixtures";
import { isPng, MAX_PIXELS, pngSize } from "@/units/test-set-quality/render/protocol";
import type { RendererPool, RenderOutcome } from "@/units/test-set-quality/render/pool";
import { bundleMissing, childPool, describeIf, requestId } from "./rendererHarness";

let n = 0;
const next = () => requestId((n += 1));

function value(answer: Awaited<ReturnType<RendererPool["check"]>>): RenderOutcome {
  if (!answer.ok) throw new Error(answer.error.code);
  return answer.value;
}

describeIf("the renderer bundle", bundleMissing(), () => {
  let pool: RendererPool;
  beforeAll(() => {
    pool = childPool({ warm: 1 });
    pool.start();
  });
  afterAll(() => pool.stop());

  it("checks a one-page PDF: one page, no flags, and page 1's picture as a PNG within 4,000 pixels", async () => {
    const out = value(await pool.check(onePagePdf(), next()));
    expect(out.outcome).toBe("ok");
    if (out.outcome !== "ok") return;
    expect(out.pageCount).toBe(1);
    expect(out.flags).toEqual({
      encrypted: false,
      embeddedFiles: false,
      javascript: false,
      launchAction: false,
      xfa: false,
    });
    expect(out.png && isPng(out.png)).toBe(true);
    const size = pngSize(out.png!)!;
    expect(Math.max(size.width, size.height)).toBeLessThanOrEqual(MAX_PIXELS);
    // A4 (595 x 842 points) at 150 dpi, rounded down: 1239 x 1754.
    expect(size).toEqual({ width: 1239, height: 1754 });
  });

  it("reports two pages for a two-page PDF and renders page 2 on request", async () => {
    const check = value(await pool.check(multiPagePdf(2), next()));
    expect(check.outcome === "ok" && check.pageCount).toBe(2);
    const page = value(await pool.page(multiPagePdf(2), 2, next()));
    expect(page.outcome === "ok" && page.png && isPng(page.png)).toBe(true);
  });

  it("refuses a page past the last", async () => {
    const page = value(await pool.page(multiPagePdf(2), 3, next()));
    expect(page.outcome).toBe("refused");
  });

  it.each([
    ["JavaScript", javascriptPdf, "javascript"],
    ["launch action", launchActionPdf, "launchAction"],
    ["embedded file", embeddedFilePdf, "embeddedFiles"],
    ["XFA", xfaPdf, "xfa"],
  ] as const)("flags a %s PDF in check mode and draws no picture", async (_name, make, flag) => {
    const out = value(await pool.check(make(), next()));
    expect(out.outcome).toBe("ok");
    if (out.outcome !== "ok") return;
    expect(out.flags?.[flag]).toBe(true);
    expect(out.png).toBeUndefined();
  });

  it("flags an encrypted PDF", async () => {
    const out = value(await pool.check(encryptedPdf(), next()));
    expect(out.outcome === "ok" && out.flags?.encrypted).toBe(true);
  });

  it("renders a PDF with an embedded font program without running anything", async () => {
    const out = value(await pool.check(embeddedFontPdf(), next()));
    expect(["ok", "refused"]).toContain(out.outcome);
    if (out.outcome === "ok") expect(out.flags?.javascript).toBe(false);
  });

  it("refuses a file that is not a PDF", async () => {
    const out = value(await pool.check(syntheticPng(), next()));
    expect(out.outcome).toBe("refused");
  });

  // The child-process form has no operating-system memory limit (it is a guard rail, not the
  // isolation), so here the 2 GiB image may decode; the 1 GiB limit that ends it as `memory` is
  // proven in isolation.container.test.ts and isolation.process.test.ts.
  it("survives a memory bomb: memory, or a picture still within 4,000 pixels", async () => {
    const out = value(await pool.page(await memoryBombPdf(), 1, next()));
    expect(["ok", "memory"]).toContain(out.outcome);
    if (out.outcome === "ok" && out.png) {
      const size = pngSize(out.png)!;
      expect(Math.max(size.width, size.height)).toBeLessThanOrEqual(MAX_PIXELS);
    }
  });

  it("kills a slow page at the page limit and answers timeout", async () => {
    const slow = childPool({ pageLimitMs: 300 });
    try {
      const out = value(await slow.page(slowPagePdf(), 1, next()));
      expect(out.outcome).toBe("timeout");
    } finally {
      slow.stop();
    }
  });
});

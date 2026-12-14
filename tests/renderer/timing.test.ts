// Step 16: the renderer timing (NFR1.2; performance-design section 2): the short form checks
// synthetic 1 MB, 5 MB and 25 MB one-page PDFs within the 20 s page limit and reports the time of
// each; the full form (TEST_SET_PERF_FORM=full) adds a 60-page original rendered page by page.
import { multiPagePdf, paddedPdf } from "@/scripts/test-set-quality/fixtures";
import { bundleMissing, childPool, describeIf, requestId } from "./rendererHarness";

let n = 3000;
const next = () => requestId((n += 1));
const FULL = process.env.TEST_SET_PERF_FORM === "full";

describeIf("renderer timing", bundleMissing(), () => {
  it.each([1_000_000, 5_000_000, 25_000_000])(
    "checks a %d-byte page within the 20 s limit",
    async (bytes) => {
      const pool = childPool();
      try {
        const file = paddedPdf(bytes);
        expect(file.byteLength).toBeGreaterThan(bytes * 0.99);
        const started = Date.now();
        const out = await pool.check(file, next());
        const ms = Date.now() - started;
        console.log(`renderer timing: ${bytes} bytes checked in ${ms} ms`);
        expect(out.ok && out.value.outcome).toBe("ok");
        expect(ms).toBeLessThan(20_000);
      } finally {
        pool.stop();
      }
    },
  );

  (FULL ? it : it.skip)(
    "renders a 60-page original page by page (full form)",
    async () => {
      const pool = childPool();
      try {
        const file = multiPagePdf(60);
        const started = Date.now();
        for (let page = 1; page <= 60; page += 1) {
          const out = await pool.page(file, page, next());
          expect(out.ok && out.value.outcome).toBe("ok");
        }
        console.log(`renderer timing: 60 pages in ${Date.now() - started} ms`);
      } finally {
        pool.stop();
      }
    },
    1_300_000,
  );
});

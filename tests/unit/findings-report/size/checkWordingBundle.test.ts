// The checkWording bundle size (findings-report plan Step 23; NFR11.2, TS-9, R-16): the module
// bundled for the browser with esbuild (a development dependency), minified, and gzipped with Node
// `zlib` at the default level 6, is at most 15 KB. This measures the module's own contribution now;
// the Playwright check measures the letter page's delta once family-ui builds the page.
import path from "node:path";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";
import { CHECK_WORDING_CHUNK_MARKER } from "@/units/findings-report/checkWording";

const ROOT = path.resolve(__dirname, "../../../..");
const ENTRY = path.join(ROOT, "units/findings-report/checkWording/index.ts");
const LIMIT_BYTES = 15 * 1024;
const GZIP_LEVEL = 6;

async function bundle() {
  const out = await build({
    entryPoints: [ENTRY],
    bundle: true,
    minify: true,
    format: "esm",
    platform: "browser",
    target: "es2020",
    write: false,
    logLevel: "silent",
    alias: { "@": ROOT },
    // Anything a browser cannot load fails the build rather than being left external.
    external: [],
  });
  expect(out.errors).toEqual([]);
  expect(out.outputFiles).toHaveLength(1);
  return out.outputFiles[0].text;
}

describe("checkWording bundle (NFR11.2)", () => {
  jest.setTimeout(60_000);

  it("bundles for the browser, minified, to at most 15 KB gzipped", async () => {
    const code = await bundle();
    const gzipped = gzipSync(code, { level: GZIP_LEVEL }).byteLength;
    console.info(`checkWording bundle: ${code.length} bytes minified, ${gzipped} bytes gzipped`);
    expect(gzipped).toBeLessThanOrEqual(LIMIT_BYTES);
  });

  it("keeps the chunk marker the letter-page check looks for, and pulls in no server code", async () => {
    const code = await bundle();
    expect(code).toContain(CHECK_WORDING_CHUNK_MARKER);
    expect(code).not.toMatch(/server-only|node:|process\.env|require\(/);
  });
});

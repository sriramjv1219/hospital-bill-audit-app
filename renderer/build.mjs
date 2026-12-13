#!/usr/bin/env node
// Builds the renderer bundle (test-set-quality code-generation Step 15; cicd-pipeline section 2,
// renderer-checks step 3):
//   renderer/dist/renderer.mjs   the entry point and the shared protocol, as one file (esbuild)
//   renderer-bundle.tgz          dist/renderer.mjs, package.json and package-lock.json, made
//                                byte for byte the same from the same sources (fixed times, owners
//                                and order), so its SHA-256 names exactly what was tested
// pdfjs-dist and @napi-rs/canvas are not bundled: the image and the launcher install them from the
// renderer's own lockfile, so the native canvas binary always matches the platform it runs on.
// Usage: node renderer/build.mjs        prints the bundle's SHA-256 on the last line
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";

const here = import.meta.dirname;
const root = path.resolve(here, "..");
const dist = path.join(here, "dist");
mkdirSync(dist, { recursive: true });

await build({
  entryPoints: [path.join(here, "src", "main.ts")],
  outfile: path.join(dist, "renderer.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  external: ["pdfjs-dist", "pdfjs-dist/*", "@napi-rs/canvas"],
  legalComments: "none",
  logLevel: "warning",
});

/** One ustar entry: a 512-byte header with fixed owner, mode and time, then the padded content. */
function tarEntry(name, content) {
  const header = Buffer.alloc(512, 0);
  const put = (text, offset, length) => header.write(text, offset, length, "utf8");
  const octal = (value, length) => `${value.toString(8).padStart(length - 1, "0")}\0`;
  put(name, 0, 100);
  put(octal(0o644, 8), 100, 8);
  put(octal(0, 8), 108, 8);
  put(octal(0, 8), 116, 8);
  put(octal(content.length, 12), 124, 12);
  put(octal(0, 12), 136, 12);
  put("        ", 148, 8);
  put("0", 156, 1);
  put("ustar\0", 257, 6);
  put("00", 263, 2);
  let sum = 0;
  for (const byte of header) sum += byte;
  put(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8);
  const padding = Buffer.alloc((512 - (content.length % 512)) % 512, 0);
  return Buffer.concat([header, content, padding]);
}

const files = [
  ["dist/renderer.mjs", path.join(dist, "renderer.mjs")],
  ["package.json", path.join(here, "package.json")],
  ["package-lock.json", path.join(here, "package-lock.json")],
];
const tar = Buffer.concat([
  ...files.map(([name, file]) => tarEntry(name, readFileSync(file))),
  Buffer.alloc(1024, 0),
]);
const bundle = gzipSync(tar, { level: 9 });
const out = path.join(root, "renderer-bundle.tgz");
writeFileSync(out, bundle);
const sha256 = createHash("sha256").update(bundle).digest("hex");
writeFileSync(path.join(dist, "bundle.sha256"), `${sha256}\n`);
console.log(`renderer bundle: ${path.relative(root, out)}`);
console.log(sha256);

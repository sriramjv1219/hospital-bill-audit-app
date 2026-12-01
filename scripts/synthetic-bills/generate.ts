/**
 * The synthetic-bill fixture generator (code-generation plan Step 2). Writes, from invented
 * values only, every synthetic page with its recorded reading (keyed by the SHA-256 of the
 * page bytes) and its answer key:
 *
 *   tests/fixtures/synthetic/bill-analysis/pages/*        the pages
 *   tests/fixtures/synthetic/bill-analysis/answer-keys/*  what a correct reading holds
 *   tests/fixtures/synthetic/bill-analysis/recordings.json
 *   tests/fixtures/synthetic/bill-analysis/manifest.json
 *   units/bill-analysis/probe/pages/*                     the reader probe pages
 *   units/bill-analysis/probe/probe-recordings.json
 *
 * Deterministic: running it twice gives byte-identical files, and a test checks the committed
 * files against a fresh run. Usage: `npx tsx scripts/synthetic-bills/generate.ts`.
 * No real or redacted bill is ever used (team.md Testing Posture).
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { MULTI_PAGE, PAGES } from "./bills";
import {
  answerKeyFor,
  recordingFor,
  renderMultiPagePdf,
  renderPage,
  sha256Hex,
  type PageReadingRecord,
} from "./render";

/** Where the generator writes, relative to the repository root. */
export const FIXTURE_DIR = "tests/fixtures/synthetic/bill-analysis";
export const PROBE_DIR = "units/bill-analysis/probe";

/** One manifest entry. */
export interface ManifestEntry {
  id: string;
  file: string;
  sha256: string;
  documentType: string;
  format: string;
  pages: number;
}

const json = (value: unknown) => new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`);

/** Every generated file, by its path relative to the repository root. */
export function generateAll(): Map<string, Uint8Array> {
  const files = new Map<string, Uint8Array>();
  const recordings: Record<string, { id: string; reading: PageReadingRecord }> = {};
  const probeRecordings: Record<string, { id: string; reading: PageReadingRecord }> = {};
  const manifest: ManifestEntry[] = [];

  for (const spec of PAGES) {
    const bytes = renderPage(spec);
    const sha256 = sha256Hex(bytes);
    const reading = recordingFor(spec);
    if (spec.destination === "probe") {
      files.set(`${PROBE_DIR}/pages/${spec.fileName}`, bytes);
      probeRecordings[sha256] = { id: spec.id, reading };
      continue;
    }
    files.set(`${FIXTURE_DIR}/pages/${spec.fileName}`, bytes);
    files.set(`${FIXTURE_DIR}/answer-keys/${spec.id}.json`, json(answerKeyFor(spec)));
    recordings[sha256] = { id: spec.id, reading };
    manifest.push({
      id: spec.id,
      file: `pages/${spec.fileName}`,
      sha256,
      documentType: spec.documentType,
      format: spec.format,
      pages: 1,
    });
  }
  for (const multi of MULTI_PAGE) {
    const bytes = renderMultiPagePdf(multi.pages);
    files.set(`${FIXTURE_DIR}/pages/${multi.fileName}`, bytes);
    manifest.push({
      id: multi.fileName.replace(/\.pdf$/, ""),
      file: `pages/${multi.fileName}`,
      sha256: sha256Hex(bytes),
      documentType: multi.pages[0].documentType,
      format: "pdf-text",
      pages: multi.pages.length,
    });
  }
  const notice = "Synthetic: every value is invented for software tests; no real bill.";
  files.set(`${FIXTURE_DIR}/recordings.json`, json({ schemaVersion: 1, notice, recordings }));
  files.set(`${FIXTURE_DIR}/manifest.json`, json({ schemaVersion: 1, notice, pages: manifest }));
  files.set(
    `${PROBE_DIR}/probe-recordings.json`,
    json({ schemaVersion: 1, notice, recordings: probeRecordings }),
  );
  return files;
}

/** Writes every generated file under `root`. */
export async function writeAll(root: string): Promise<string[]> {
  const written: string[] = [];
  for (const [relative, bytes] of generateAll()) {
    const target = path.join(root, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, bytes);
    written.push(relative);
  }
  return written;
}

const isMain = process.argv[1] && /generate\.ts$/.test(process.argv[1]);
if (isMain) {
  const root = path.resolve(__dirname, "../..");
  writeAll(root)
    .then((written) => console.log(`synthetic-bills: wrote ${written.length} files`))
    .catch((error: unknown) => {
      console.error("synthetic-bills: failed", error);
      process.exitCode = 1;
    });
}

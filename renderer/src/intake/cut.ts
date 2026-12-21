/*
 * The PDF route of the intake modes (document-intake security-design section 7; BR3.7, BR3.8,
 * NFR4.1, NFR4.3, NFR7.9, NFR7.10, NFR7.16, NFR7.17). On qpdf's in-memory file system only:
 *   1. unlock: `--decrypt`, with the password through `--password-file` when one was sent, and
 *      the password file overwritten and removed at once;
 *   2. dump the unlocked file as JSON and build the cleaning update (clean.ts);
 *   3. apply it, then split the cleaned file into one-page parts with a deterministic ID;
 *   4. check every part: its own dump holds no forbidden key, it opens in pdf.js with one page,
 *      it is at most 25,000,000 bytes, and the parts are at most 100,000,000 bytes together.
 * Any part that fails makes the file `damaged`. An owner-password-only file opens without a
 * password (NFR4.3).
 */
import {
  MAX_PART_BYTES,
  MAX_PARTS_TOTAL_BYTES,
  type IntakeOutcome,
} from "../../../contracts/server/renderer/protocol.ts";
import { cleaningUpdate, forbiddenIn } from "./clean.ts";
import { openPdf, pageOneText, partOpens } from "./check.ts";
import { loadQpdf, runQpdf, type QpdfModule } from "./qpdfLoad.ts";

/** What the PDF route answers. */
export interface PdfAnswer {
  readonly outcome: IntakeOutcome;
  readonly pageCount?: number;
  readonly encrypted: boolean;
  readonly text: string;
  readonly parts: readonly Uint8Array[];
}

const ENCRYPT = new TextEncoder().encode("/Encrypt");

/** True when the trailer or cross-reference stream names an encryption dictionary. */
export function looksEncrypted(bytes: Uint8Array): boolean {
  outer: for (let i = 0; i + ENCRYPT.length <= bytes.length; i += 1) {
    for (let j = 0; j < ENCRYPT.length; j += 1) if (bytes[i + j] !== ENCRYPT[j]) continue outer;
    return true;
  }
  return false;
}

/** qpdf exit statuses: 0 success, 3 success with warnings; anything else failed. */
const succeeded = (status: number) => status === 0 || status === 3;

function readJson(q: QpdfModule, file: string): unknown {
  return JSON.parse(new TextDecoder().decode(q.FS.readFile(file)));
}

/** Unlocks the file into `/unlocked.pdf`, using and wiping the password. */
function unlock(
  q: QpdfModule,
  file: Uint8Array,
  password: Uint8Array,
): "ok" | "encrypted" | "wrong-password" | "damaged" {
  q.FS.writeFile("/in.pdf", file);
  const args = ["--decrypt", "/in.pdf", "/unlocked.pdf"];
  if (password.byteLength > 0) {
    q.FS.writeFile("/pw", password);
    args.unshift("--password-file=/pw");
  }
  let status: number;
  try {
    status = runQpdf(q, args);
  } finally {
    if (password.byteLength > 0) {
      q.FS.writeFile("/pw", new Uint8Array(password.byteLength));
      q.FS.unlink("/pw");
    }
    password.fill(0);
  }
  if (succeeded(status)) return "ok";
  if (!looksEncrypted(file)) return "damaged";
  return password.byteLength > 0 ? "wrong-password" : "encrypted";
}

/** True for an allocation failure, which the renderer answers by exiting as `memory`. */
export function isMemoryError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return error instanceof RangeError || /alloc|out of memory|memory/i.test(message);
}

function partNumber(name: string): number {
  const match = /^part-(\d+)\.pdf$/.exec(name);
  return match ? Number(match[1]) : Number.NaN;
}

/**
 * Runs the PDF route. `cut` false is `intake-inspect`: unlock, count pages and read page-1 text
 * without making parts.
 */
export async function pdfRoute(
  file: Uint8Array,
  password: Uint8Array,
  maxPages: number,
  cut: boolean,
): Promise<PdfAnswer> {
  const encrypted = looksEncrypted(file);
  const q = await loadQpdf();
  const unlocked = unlock(q, file, password);
  if (unlocked !== "ok") return { outcome: unlocked, encrypted, text: "", parts: [] };
  const opened = await openPdf(q.FS.readFile("/unlocked.pdf"));
  if (!opened) return { outcome: "damaged", encrypted, text: "", parts: [] };
  let pageCount: number;
  let text: string;
  try {
    pageCount = opened.doc.numPages;
    text = pageCount >= 1 ? await pageOneText(opened.doc) : "";
  } catch (error) {
    // A memory failure ends the renderer as `memory` (main.ts); anything else is a damaged file.
    if (isMemoryError(error)) throw error;
    return { outcome: "damaged", encrypted, text: "", parts: [] };
  } finally {
    await opened.close();
  }
  if (pageCount < 1) return { outcome: "damaged", encrypted, text: "", parts: [] };
  if (pageCount > maxPages) {
    return { outcome: "too-many-pages", pageCount, encrypted, text: "", parts: [] };
  }
  if (!cut) return { outcome: "ok", pageCount, encrypted, text, parts: [] };

  const damaged: PdfAnswer = { outcome: "damaged", encrypted, text: "", parts: [] };
  if (
    !succeeded(
      runQpdf(q, ["/unlocked.pdf", "--json-output=2", "--json-stream-data=none", "/dump.json"]),
    )
  )
    return damaged;
  let update: unknown;
  try {
    update = cleaningUpdate(readJson(q, "/dump.json"));
  } catch {
    return damaged;
  }
  q.FS.writeFile("/update.json", JSON.stringify(update));
  if (!succeeded(runQpdf(q, ["/unlocked.pdf", "/clean.pdf", "--update-from-json=/update.json"])))
    return damaged;
  const split = runQpdf(q, [
    "/clean.pdf",
    "--deterministic-id",
    "--remove-page-labels",
    "--split-pages",
    "/part-%d.pdf",
  ]);
  if (!succeeded(split)) return damaged;
  const names = q.FS.readdir("/")
    .filter((n) => n.startsWith("part-"))
    .sort((a, b) => partNumber(a) - partNumber(b));
  if (names.length !== pageCount || names.some((n) => Number.isNaN(partNumber(n)))) return damaged;
  const parts: Uint8Array[] = [];
  let total = 0;
  for (const name of names) {
    const part = q.FS.readFile(`/${name}`).slice();
    total += part.byteLength;
    if (part.byteLength < 1 || part.byteLength > MAX_PART_BYTES || total > MAX_PARTS_TOTAL_BYTES)
      return damaged;
    if (
      !succeeded(
        runQpdf(q, [`/${name}`, "--json-output=2", "--json-stream-data=none", "/part.json"]),
      )
    )
      return damaged;
    try {
      if (forbiddenIn(readJson(q, "/part.json")).length > 0) return damaged;
    } catch {
      return damaged;
    }
    if (!(await partOpens(part))) return damaged;
    parts.push(part);
    q.FS.unlink(`/${name}`);
  }
  return { outcome: "ok", pageCount, encrypted, text, parts };
}

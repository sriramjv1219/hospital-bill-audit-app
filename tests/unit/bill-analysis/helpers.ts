// Shared helpers for the bill-analysis tests: the generated synthetic fixtures, the canaries
// and throwaway keys. Every bill here is made up; no real or redacted bill is ever used.
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { PageReading } from "@/contracts/types/shapes";
import type { AnswerKey } from "@/scripts/synthetic-bills/render";
import type { ManifestEntry } from "@/scripts/synthetic-bills/generate";

export { CANARIES, CANARY_VALUES } from "@/scripts/synthetic-bills/canaries";

export const REPO_ROOT = path.resolve(__dirname, "../../..");
export const FIXTURES = path.join(REPO_ROOT, "tests/fixtures/synthetic/bill-analysis");

export interface RecordingEntry {
  readonly id: string;
  readonly reading: PageReading;
}

export async function loadManifest(): Promise<ManifestEntry[]> {
  const doc = JSON.parse(await readFile(path.join(FIXTURES, "manifest.json"), "utf8"));
  return doc.pages as ManifestEntry[];
}

export async function loadRecordings(): Promise<Record<string, RecordingEntry>> {
  const doc = JSON.parse(await readFile(path.join(FIXTURES, "recordings.json"), "utf8"));
  return doc.recordings as Record<string, RecordingEntry>;
}

/** The bytes of one generated page, by its id in the manifest. */
export async function pageBytes(id: string): Promise<Uint8Array> {
  const entry = (await loadManifest()).find((e) => e.id === id);
  if (!entry) throw new Error(`no synthetic page ${id}`);
  return new Uint8Array(await readFile(path.join(FIXTURES, entry.file)));
}

export async function answerKey(id: string): Promise<AnswerKey> {
  return JSON.parse(await readFile(path.join(FIXTURES, "answer-keys", `${id}.json`), "utf8"));
}

/** A fresh throwaway 256-bit key, never committed (unit-test-instructions.md "Mocking"). */
export function throwawayKey(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(32));
}

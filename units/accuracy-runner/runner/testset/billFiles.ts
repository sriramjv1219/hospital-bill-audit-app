import "server-only";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { z } from "zod";
import { BILLS_DIR, type Manifest } from "@/units/accuracy-runner/shared/manifest";
import { failingPath } from "@/units/accuracy-runner/shared/schemaPath";
import {
  AnswerKeyFile,
  BILL_FILES,
  CoverageFile,
  LabelledBillFile,
  PAGE_FILE_PATTERN,
} from "@/units/accuracy-runner/runner/model/billFiles";
import { pageProblem } from "@/units/accuracy-runner/runner/testset/pages";

/*
 * Reading the files of a bill once it has passed the synthetic proof (security-design.md section 3;
 * NFR7.3, NFR16.2). Only bills the manifest lists are ever opened: the folder of a bill is found by
 * its listed ID, and the `bills` folder is never listed. A file that fails its schema or the page
 * limits leaves the bill out with `bad-file` and the failing field's path, never the value.
 */

/** The folder of one listed bill. The ID has passed the manifest's pattern, so it is a plain name. */
export function billDir(testSetRoot: string, testBillId: string): string {
  return path.join(testSetRoot, BILLS_DIR, testBillId);
}

/** The bills to run: exactly those the manifest lists, in sorted order (NFR16.2, NFR6.1). */
export function listedBills(manifest: Manifest): readonly string[] {
  return [...manifest.testBillIds].sort();
}

/** One page of an admitted bill. */
export interface BillPage {
  readonly pageNumber: number;
  readonly file: string;
  readonly bytes: Uint8Array;
}

/** The checked files of an admitted bill. */
export interface AdmittedFiles {
  readonly answerKey: AnswerKeyFile;
  readonly labelled: LabelledBillFile;
  readonly coverage: CoverageFile;
  readonly pages: readonly BillPage[];
}

/** A bill folder's admitted files, or the file that was refused (`bad-file`; section 2.2). */
export type BillFilesRead =
  | ({ readonly ok: true } & AdmittedFiles)
  | { readonly ok: false; readonly reason: "bad-file"; readonly path: string };

const bad = (where: string): BillFilesRead => ({ ok: false, reason: "bad-file", path: where });

async function jsonFile<T extends z.ZodType>(
  dir: string,
  name: string,
  schema: T,
  label: string,
): Promise<{ ok: true; value: z.output<T> } | { ok: false; path: string }> {
  let raw: unknown;
  try {
    raw = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(await readFile(path.join(dir, name))),
    );
  } catch {
    return { ok: false, path: `${label}(file)` };
  }
  const parsed = schema.safeParse(raw);
  if (!parsed.success) return { ok: false, path: `${label}.${failingPath(parsed.error)}` };
  return { ok: true, value: parsed.data };
}

/**
 * Reads and checks the label files and pages of a proven bill (section 3). `files` is the bill's
 * listing from the proof. Every file must name the same bill, and the answer key's pages must be
 * exactly the bill's page files.
 */
export async function readBillFiles(
  dir: string,
  testBillId: string,
  files: readonly string[],
): Promise<BillFilesRead> {
  const key = await jsonFile(dir, BILL_FILES.answerKey, AnswerKeyFile, "answerKey");
  if (!key.ok) return bad(key.path);
  const labelled = await jsonFile(dir, BILL_FILES.labelledBill, LabelledBillFile, "labelledBill");
  if (!labelled.ok) return bad(labelled.path);
  const coverage = await jsonFile(dir, BILL_FILES.coverage, CoverageFile, "coverage");
  if (!coverage.ok) return bad(coverage.path);
  for (const [name, value] of [
    ["answerKey", key.value],
    ["labelledBill", labelled.value],
    ["coverage", coverage.value],
  ] as const) {
    if (value.testBillId !== testBillId) return bad(`${name}.testBillId`);
  }
  const pageFiles = files.filter((f) => f.startsWith("pages/"));
  const keyFiles = key.value.pages.map((p) => p.file);
  if (pageFiles.length !== keyFiles.length || pageFiles.some((f, i) => f !== keyFiles[i])) {
    return bad("answerKey.pages");
  }
  const pages: BillPage[] = [];
  for (const [i, page] of key.value.pages.entries()) {
    if (!PAGE_FILE_PATTERN.test(page.file) || page.pageNumber !== i + 1) {
      return bad(`answerKey.pages[${i}]`);
    }
    const bytes = new Uint8Array(await readFile(path.join(dir, page.file)));
    if (pageProblem(page.file, bytes) !== undefined) return bad(`pages[${i}]`);
    pages.push({ pageNumber: page.pageNumber, file: page.file, bytes });
  }
  return {
    ok: true,
    answerKey: key.value,
    labelled: labelled.value,
    coverage: coverage.value,
    pages,
  };
}

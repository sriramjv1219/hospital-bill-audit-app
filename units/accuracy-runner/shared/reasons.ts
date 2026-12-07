/**
 * The reason codes of the accuracy runner (security-design.md sections 2.2, 3, 5.4, 6 and 8;
 * code-generation plan Step 3). Shared by the launcher and the runner. A reason code is the only
 * thing ever printed or logged about why a bill or a run failed: never a message, a value or a
 * stack trace (NFR8.1).
 */
export const REASON_CODES = [
  /** The bill folder holds a file the generator does not write (section 2.2). */
  "extra-file",
  /** A file the generator writes is absent, including `generator-inputs.json` (section 2.2). */
  "missing-file",
  /** A file differs from the one regenerated from `generator-inputs.json` (section 2.2). */
  "not-synthetic",
  /** The generator version is not the one built into this image (section 2.2). */
  "unknown-generator",
  /** An entry is a link or anything other than a regular file or folder (section 2.2). */
  "not-regular-file",
  /** A label file or a page fails its schema or the page limits (section 3). */
  "bad-file",
  /** The manifest fails its strict schema; the run stops before any bill is read (section 3). */
  "bad-manifest",
  /** The rule snapshot is refused by `loadSnapshotFile`; the run stops (section 3, NFR7.12). */
  "bad-snapshot",
  /** A bill with no labelled lines; left out of the reading figures (section 4.3). */
  "no-labelled-lines",
  /** The reader failed on a page after its retries (section 6). */
  "reader-failed",
  /** The checks failed on a bill (section 6). */
  "checks-failed",
  /** No bill feeds any figure; no result file is written (section 6). */
  "nothing-scored",
  /** The result object fails the shared `AccuracyRunResult` schema; no file (section 5.2). */
  "invalid-result",
  /** An uncaught error; logged with the run ID only (section 8). */
  "internal-error",
  /** The launcher skipped pruning because the manifest is bad (section 5.4). */
  "prune-skipped-bad-manifest",
  /** The image's model files differ from the reader's lock file; the run stops (section 1). */
  "model-checksum-mismatch",
  /**
   * The `--commit` argument differs from the commit in `/app/build-info.json`; the run stops before
   * anything is read (section 9; review R-08).
   */
  "commit-mismatch",
  /** The launcher refused a test-set or output folder inside, equal to or above the repository (section 2.4). */
  "unsafe-path",
  /** The launcher's arguments are missing or malformed (plan Step 11). */
  "bad-arguments",
  /** The image's base Node version differs from `.nvmrc`; nothing is built (section 1). */
  "node-version-mismatch",
  /** `git` or `docker build` failed; nothing is run (section 1). */
  "build-failed",
  /** The container's exit code, run log or fingerprint was not accepted; the result is deleted (section 5.2). */
  "result-rejected",
  /** A check below its class target, listed in the summary (AC9.4.4). */
  "stays-in-shadow",
  /** A figure or check with nothing behind it, listed in the summary (section 4.3). */
  "not-measured",
  /** A check whose definition gives neither "Likely error" nor "Worth asking"; not judged (Q8 B). */
  "no-class",
] as const;

/** One reason code. */
export type ReasonCode = (typeof REASON_CODES)[number];

const REASON_SET: ReadonlySet<string> = new Set(REASON_CODES);

/** True when `value` is one of the runner's reason codes. */
export function isReasonCode(value: unknown): value is ReasonCode {
  return typeof value === "string" && REASON_SET.has(value);
}

/** The reason codes that refuse a bill before it is read (sections 2.2 and 3). */
export const REFUSAL_CODES = [
  "extra-file",
  "missing-file",
  "not-synthetic",
  "unknown-generator",
  "not-regular-file",
  "bad-file",
] as const satisfies readonly ReasonCode[];

/** One refusal code. */
export type RefusalCode = (typeof REFUSAL_CODES)[number];

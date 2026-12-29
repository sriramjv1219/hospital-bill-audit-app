// The missed-message check (family-ui code generation Step 44; NFR8.5, NFR8.6; security design
// section 10; Infrastructure Design R-07). A tab cannot know that it missed a channel message, so on
// every return to view, after a 200 status, a tab holding check data asks whether the session the
// cookie names is still the check it shows. One read, `GET /uploads`, decides; a tab that removed
// all its own files also reads `GET /progress`. A `/progress` 404 is never used on its own and
// `reportReady` never at all (R-09). The answer is a verdict, and the files listed when the tab
// could not prove the listing is its own ("unproven"), so the caller can redraw `/upload` from it.
import { isFileListing, type GuardedFile } from "@/units/family-ui/api/guards";
import { isFamilyError } from "@/units/family-ui/api/errors";
import type { IdState } from "./store";

/** The verdicts (security design section 10, plus R-07 step 4's "unproven"). */
export type SameVerdict = "same" | "other" | "ended" | "offline" | "no-answer" | "unproven";

/** What the check knows of the tab: the held file IDs and whether they were rebuilt (R-07). */
export interface HeldCheck {
  readonly ids: readonly string[];
  /** `"not-read"`: the load-time rebuild never succeeded. Undefined counts as read (IDs from 201s). */
  readonly idState?: IdState;
}

/** The two reads, each throwing a `FamilyError` as `api()` does (tests give fakes). */
export interface SameCheckReads {
  /** `GET /uploads`: the listed files. */
  uploads(): Promise<readonly GuardedFile[]>;
  /** `GET /progress`: resolves on 200, throws on anything else (404 included). */
  progress(): Promise<void>;
}

/** The verdict, and for "unproven" the fresh listing. */
export interface SameResult {
  readonly verdict: SameVerdict;
  readonly files?: readonly GuardedFile[];
}

/**
 * The class of a failed read (section 10's table): 401 ended; `403 GATE_NOT_PASSED` other; a
 * network failure offline; a timeout, 429, 5xx, a refused answer shape or any other code no answer.
 */
export function failureVerdict(error: unknown): SameVerdict {
  if (!isFamilyError(error)) return "no-answer";
  if (error.status === 401 || error.code === "SESSION_INVALID") return "ended";
  if (error.status === 403 && error.code === "GATE_NOT_PASSED") return "other";
  if (error.code === "NETWORK") return "offline";
  return "no-answer";
}

function isNotFound(error: unknown): boolean {
  return isFamilyError(error) && error.status === 404;
}

/**
 * Is the session still the tab's check?
 * - `"not-read"` (R-07 step 4): a 200 listing is never used to record IDs; the answer is
 *   "unproven" with the fresh files, for the caller to decide by address.
 * - An empty held set (R-07, own removals): an empty list with `GET /progress` 200 is "same"; an
 *   empty list with a 404, or a list with any file, is "other". It is never "same" otherwise.
 * - Otherwise: "same" when any held ID is listed, "other" when none is.
 * Failures take `failureVerdict`.
 */
export async function stillSameCheck(held: HeldCheck, reads: SameCheckReads): Promise<SameResult> {
  let files: readonly GuardedFile[];
  try {
    files = await reads.uploads();
  } catch (error) {
    return { verdict: failureVerdict(error) };
  }
  if (held.idState === "not-read") return { verdict: "unproven", files };
  if (held.ids.length === 0) {
    if (files.length > 0) return { verdict: "other" };
    try {
      await reads.progress();
      return { verdict: "same" };
    } catch (error) {
      return { verdict: isNotFound(error) ? "other" : failureVerdict(error) };
    }
  }
  const listed = new Set(files.map((f) => f.fileId));
  return { verdict: held.ids.some((id) => listed.has(id)) ? "same" : "other" };
}

/**
 * R-07 step 2: true when a 200 listing may record the tab's file IDs: the rebuild is pending and
 * the tab has stayed visible since its data was loaded, so it has heard every channel message.
 */
export function mayRecordIds(idState: IdState | undefined, visibleSinceLoad: boolean): boolean {
  return idState === "not-read" && visibleSinceLoad;
}

/** The IDs of a `GET /uploads` answer, or undefined when it is not a listing. */
export function listedIds(value: unknown): string[] | undefined {
  return isFileListing(value) ? value.files.map((f) => f.fileId) : undefined;
}

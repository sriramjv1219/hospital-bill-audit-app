// What the start screen finds out before drawing (W1 step 2; BR1.7, BR1.8; S35, S36): whether this
// browser has a check with real progress, without creating a session. The reads are quiet on 401:
// a 401 here means "no session yet", never "the session ended".
import type { Progress } from "@/contracts/types/shapes";
import { api, type ApiCall } from "@/units/family-ui/api/api";
import { isFamilyError } from "@/units/family-ui/api/errors";
import { isFileListing, isIdleStatus, isProgress } from "@/units/family-ui/api/guards";
import type { EndView } from "@/units/family-ui/journey/endTab";
import type { FamilyAddress } from "@/units/family-ui/journey/familyGo";

/** The ending views at `/` (BR1.10). */
export const END_VIEWS: readonly EndView[] = [
  "ended",
  "discarded",
  "discarded-deleting",
  "done",
  "done-deleting",
];

/** The ending view an address flag names, or undefined for none or an unknown value. */
export function endViewOf(flag: string | readonly string[] | undefined): EndView | undefined {
  const value = Array.isArray(flag) ? flag[0] : flag;
  return (END_VIEWS as readonly string[]).includes(value as string)
    ? (value as EndView)
    : undefined;
}

/** What the probe found. */
export type StartProbe =
  | { readonly kind: "fresh" }
  | { readonly kind: "empty" }
  | { readonly kind: "live"; readonly route: FamilyAddress }
  | { readonly kind: "error" };

/** The call the probe uses (the real `api()` by default). */
export type ProbeCall = ApiCall;

/** Where "Continue your check" goes for a job (W1 step 6). */
export function routeOfProgress(progress: Progress): FamilyAddress {
  if (progress.reportReady) return "/report";
  if (progress.jobState === "completed") return "/confirm";
  return "/progress";
}

async function codeOf<T>(read: Promise<T>): Promise<{ value?: T; code?: string }> {
  try {
    return { value: await read };
  } catch (error) {
    return { code: isFamilyError(error) ? error.code : "INTERNAL" };
  }
}

/**
 * The real-progress test (BR1.8): the status, then the progress, then (on 404) the file list.
 * A job in any state or a listed file is real progress; a 403 or no file is an empty session.
 */
export async function probeSession(call: ProbeCall = api as ProbeCall): Promise<StartProbe> {
  const status = await codeOf(
    call("GET", "/api/session/status", { guard: isIdleStatus, quiet401: true }),
  );
  if (status.code === "SESSION_INVALID") return { kind: "fresh" };
  if (status.code) return { kind: "error" };

  const progress = await codeOf(
    call("GET", "/api/progress", { guard: isProgress, quiet401: true }),
  );
  if (progress.value) return { kind: "live", route: routeOfProgress(progress.value.value) };
  if (progress.code === "GATE_NOT_PASSED") return { kind: "empty" };
  if (progress.code === "SESSION_INVALID") return { kind: "fresh" };
  if (progress.code !== "NOT_FOUND") return { kind: "error" };

  const listed = await codeOf(
    call("GET", "/api/uploads", { guard: isFileListing, quiet401: true }),
  );
  if (listed.value) {
    return listed.value.value.files.length > 0
      ? { kind: "live", route: "/upload" }
      : { kind: "empty" };
  }
  if (listed.code === "GATE_NOT_PASSED") return { kind: "empty" };
  if (listed.code === "SESSION_INVALID") return { kind: "fresh" };
  return { kind: "error" };
}

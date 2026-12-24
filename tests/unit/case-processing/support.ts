// Shared parts of case-processing's unit tests (code-generation Steps 20, 24 and 28): a fake clock,
// the operations context on the in-memory store, synthetic pages and stub units. Every page, file
// and reading here is made up: IDs come from the contracts ID maker and no bill content exists.
// A test that covers a business scenario carries its tag, `[S<n>]`, in its name, which the scenario
// index (Step 31) checks.
import type { Result } from "@/contracts/types/errors";
import type { DocumentId, FileId, JobId, PageId, SessionId } from "@/contracts/types/ids";
import type { PageToProcess } from "@/contracts/types/interfaces/units";
import { defaultProcessingSettings } from "@/contracts/server/config/processingConfig";
import { ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import type { OperationsContext } from "@/units/case-processing/operations/context";
import { InMemoryProcessingStore } from "@/units/case-processing/store/inMemoryStore";
import type { JobPatch } from "@/units/case-processing/store/store";

/** A clock the test moves by hand. */
export interface FakeClock {
  now(): number;
  advance(ms: number): void;
  set(at: number): void;
}

export function fakeClock(start = 1_800_000_000_000): FakeClock {
  let now = start;
  return {
    now: () => now,
    advance: (ms) => void (now += ms),
    set: (at) => void (now = at),
  };
}

export const newSession = (): SessionId => newId("SessionId") as SessionId;
export const newFile = (): FileId => newId("FileId") as FileId;

/** `count` synthetic pages of one file. */
export function pagesOf(
  fileId: FileId,
  count: number,
  source: PageToProcess["source"] = "pdf",
): PageToProcess[] {
  const documentId = newId("DocumentId") as DocumentId;
  return Array.from({ length: count }, (_, i) => ({
    fileId,
    pageId: newId("PageId") as PageId,
    pageNumber: i + 1,
    documentId,
    documentType: "final-bill",
    source,
  }));
}

/** A stub `pagesToProcess` serving a fixed page list per session, counting its calls. */
export function pagesStub(pages: Map<SessionId, PageToProcess[]> = new Map()) {
  const calls: SessionId[] = [];
  let failWith: Result<never> | undefined;
  return {
    pages,
    calls,
    failNext(result: Result<never>) {
      failWith = result;
    },
    intake: {
      pagesToProcess: async (sessionId: SessionId): Promise<Result<PageToProcess[]>> => {
        calls.push(sessionId);
        if (failWith) {
          const answer = failWith;
          failWith = undefined;
          return answer;
        }
        return ok([...(pages.get(sessionId) ?? [])]);
      },
    },
  };
}

/** The operations context on a fresh in-memory store with a fake clock. */
export function operationsContext(
  over: Partial<Pick<OperationsContext, "intake" | "onQueued">> & {
    store?: InMemoryProcessingStore;
    clock?: FakeClock;
  } = {},
) {
  const clock = over.clock ?? fakeClock();
  const store = over.store ?? new InMemoryProcessingStore({ clock });
  const context: OperationsContext = {
    store,
    clock,
    settings: defaultProcessingSettings("test"),
    ...(over.intake ? { intake: over.intake } : {}),
    ...(over.onQueued ? { onQueued: over.onQueued } : {}),
  };
  return { context, store, clock };
}

/** The code of a Result, or "OK". */
export function codeOf(result: Result<unknown>): string {
  return result.ok ? "OK" : result.error.code;
}

/**
 * Ends a claimed job as its worker's fenced session step would, without a held follow-up release
 * (tests of the operations that need a finished job in front).
 */
export async function endClaimed(
  store: InMemoryProcessingStore,
  job: { readonly jobId: JobId; readonly leaseToken: number; readonly sessionId: SessionId },
  patch: JobPatch,
): Promise<void> {
  const answer = await store.sessionStep(
    job.sessionId,
    { actor: "job", work: false, fence: { jobId: job.jobId, leaseToken: job.leaseToken } },
    (view) => ({
      result: ok(true),
      change: { updateJobs: [{ jobId: job.jobId, patch: { finishedAt: view.now, ...patch } }] },
    }),
  );
  if (!answer.ok || answer.value.kind !== "decided") throw new Error("the job end was refused");
}

/** Claims the next queued job, failing the test when there is none. */
export async function claim(store: InMemoryProcessingStore, holder = "w-test") {
  const claimed = await store.claimNext(holder, 45_000);
  if (!claimed.ok || !claimed.value) throw new Error("nothing to claim");
  return claimed.value;
}

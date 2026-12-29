// family-ui code generation Step 44 (NFR8.5, NFR8.6; security design section 10; Infrastructure
// Design R-07): the missed-message check over fake reads. Synthetic file IDs only.
import type { GuardedFile } from "@/units/family-ui/api/guards";
import { FamilyError } from "@/units/family-ui/api/errors";
import {
  failureVerdict,
  listedIds,
  mayRecordIds,
  stillSameCheck,
  type SameCheckReads,
} from "@/units/family-ui/journey/sameCheck";

function file(fileId: string): GuardedFile {
  return { fileId, uploadState: "complete", sizeBytes: 100, documentType: "final-bill" };
}

function reads(uploads: () => Promise<readonly GuardedFile[]>, progress?: () => Promise<void>) {
  const r: SameCheckReads = {
    uploads: jest.fn(uploads),
    progress: jest.fn(progress ?? (async () => undefined)),
  };
  return r;
}

const listing = (...ids: string[]) => reads(async () => ids.map(file));
const failing = (error: FamilyError) =>
  reads(async () => {
    throw error;
  });

describe("stillSameCheck: a held set (section 10's table)", () => {
  const held = { ids: ["f-a", "f-b"], idState: "read" as const };

  it("is 'same' when any held ID is listed (files added elsewhere only add IDs)", async () => {
    expect((await stillSameCheck(held, listing("f-b", "f-new"))).verdict).toBe("same");
  });

  it("is 'other' when the listing names none of the held IDs", async () => {
    expect((await stillSameCheck(held, listing("f-other"))).verdict).toBe("other");
    expect((await stillSameCheck(held, listing())).verdict).toBe("other");
  });

  it.each([
    [new FamilyError("GATE_NOT_PASSED", 403), "other"],
    [new FamilyError("SESSION_INVALID", 401), "ended"],
    [new FamilyError("RATE_LIMITED", 429), "no-answer"],
    [new FamilyError("INTERNAL", 500), "no-answer"],
    [new FamilyError("STORE_UNAVAILABLE", 503), "no-answer"],
    [new FamilyError("TIMEOUT"), "no-answer"],
    [new FamilyError("NETWORK"), "offline"],
  ])("answers %s as %s", async (error, verdict) => {
    expect((await stillSameCheck(held, failing(error))).verdict).toBe(verdict);
  });

  it("never reads GET /progress for a held set (a /progress 404 is not used, R-09)", async () => {
    const r = listing("f-a");
    await stillSameCheck(held, r);
    expect(r.progress).not.toHaveBeenCalled();
  });

  it("treats an undefined rebuild state as read (IDs from the tab's own 201s)", async () => {
    expect((await stillSameCheck({ ids: ["f-a"] }, listing("f-a"))).verdict).toBe("same");
  });
});

describe("stillSameCheck: R-07 step 4, a tab that returns 'not-read'", () => {
  const held = { ids: [], idState: "not-read" as const };

  it("answers a 200 as 'unproven' with the fresh files, never as 'same'", async () => {
    const result = await stillSameCheck(held, listing("f-a"));
    expect(result.verdict).toBe("unproven");
    expect(result.files?.map((f) => f.fileId)).toEqual(["f-a"]);
    // Even when the held IDs would match, a not-read tab cannot prove the listing is its own.
    const matching = await stillSameCheck({ ids: ["f-a"], idState: "not-read" }, listing("f-a"));
    expect(matching.verdict).toBe("unproven");
  });

  it.each([
    [new FamilyError("SESSION_INVALID", 401), "ended"],
    [new FamilyError("GATE_NOT_PASSED", 403), "other"],
    [new FamilyError("RATE_LIMITED", 429), "no-answer"],
    [new FamilyError("STORE_UNAVAILABLE", 503), "no-answer"],
    [new FamilyError("TIMEOUT"), "no-answer"],
    [new FamilyError("NETWORK"), "offline"],
  ])("answers %s as %s", async (error, verdict) => {
    expect((await stillSameCheck(held, failing(error))).verdict).toBe(verdict);
  });
});

describe("stillSameCheck: an empty held set with the rebuild done (own removals)", () => {
  const held = { ids: [], idState: "read" as const };

  it("is 'same' for an empty list with GET /progress 200", async () => {
    const r = listing();
    expect((await stillSameCheck(held, r)).verdict).toBe("same");
    expect(r.progress).toHaveBeenCalledTimes(1);
  });

  it("is 'other' for an empty list with GET /progress 404", async () => {
    const r = reads(
      async () => [],
      async () => {
        throw new FamilyError("NOT_FOUND", 404);
      },
    );
    expect((await stillSameCheck(held, r)).verdict).toBe("other");
  });

  it("is 'other' for a list with any file, without reading progress", async () => {
    const r = listing("f-new");
    expect((await stillSameCheck(held, r)).verdict).toBe("other");
    expect(r.progress).not.toHaveBeenCalled();
  });

  it("takes the failure classes from GET /progress too", async () => {
    const r = reads(
      async () => [],
      async () => {
        throw new FamilyError("SESSION_INVALID", 401);
      },
    );
    expect((await stillSameCheck(held, r)).verdict).toBe("ended");
  });
});

describe("R-07 step 2: when a 200 listing may record IDs", () => {
  it("records only while 'not-read' and visible since load", () => {
    expect(mayRecordIds("not-read", true)).toBe(true);
    // Not after the tab was hidden: it may have missed a channel message.
    expect(mayRecordIds("not-read", false)).toBe(false);
    expect(mayRecordIds("read", true)).toBe(false);
    expect(mayRecordIds(undefined, true)).toBe(false);
  });

  it("reads IDs only from a well-formed listing", () => {
    expect(listedIds({ files: [file("f-a"), file("f-b")] })).toEqual(["f-a", "f-b"]);
    expect(listedIds({ files: [{ fileId: 1 }] })).toBeUndefined();
    expect(listedIds(undefined)).toBeUndefined();
  });

  it("classes anything that is not a FamilyError as no answer", () => {
    expect(failureVerdict(new Error("x"))).toBe("no-answer");
    expect(failureVerdict(new FamilyError("GUARD", 200))).toBe("no-answer");
  });
});

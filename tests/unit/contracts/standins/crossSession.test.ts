// Step 10: every stand-in lookup with another session's record ID answers exactly as for a
// missing ID (BR3.3, NFR7.4).
import type { FileId, PageId, SessionId } from "@/contracts/types/ids";
import {
  openSession,
  readFixture,
  reportOf,
  testContainer,
  upload,
  type TestContainer,
} from "../harness/standIns";

describe("cross-session lookups", () => {
  let env: TestContainer;
  let owner: SessionId;
  let other: SessionId;
  let fileId: FileId;
  let pageId: PageId;
  const missingFile = "fil_ZZZZZZZZZZZZZZZZZZZZZZ" as FileId;
  const missingPage = "pag_ZZZZZZZZZZZZZZZZZZZZZZ" as PageId;

  beforeAll(async () => {
    env = await testContainer();
    owner = await openSession(env.c);
    other = await openSession(env.c);
    fileId = await upload(env.c, owner, await readFixture("skeleton-bill.pdf"));
    const pages = await env.c.documentIntake.pagesToProcess(owner);
    pageId = pages.ok ? pages.value[0].pageId : (undefined as never);
  });
  afterAll(() => env.cleanup());

  const di = () => env.c.documentIntake;

  it.each([
    [
      "receivedOffset",
      () => di().receivedOffset({ sessionId: other, fileId }),
      () => di().receivedOffset({ sessionId: other, fileId: missingFile }),
    ],
    [
      "completeFile",
      () => di().completeFile({ sessionId: other, fileId }),
      () => di().completeFile({ sessionId: other, fileId: missingFile }),
    ],
    [
      "appendChunk",
      () => di().appendChunk({ sessionId: other, fileId, offset: 0, bytes: new Uint8Array([1]) }),
      () =>
        di().appendChunk({
          sessionId: other,
          fileId: missingFile,
          offset: 0,
          bytes: new Uint8Array([1]),
        }),
    ],
    [
      "pageImage",
      () => di().pageImage({ sessionId: other, pageId }),
      () => di().pageImage({ sessionId: other, pageId: missingPage }),
    ],
    [
      "releaseOriginal",
      () => di().releaseOriginal({ sessionId: other, fileId }),
      () => di().releaseOriginal({ sessionId: other, fileId: missingFile }),
    ],
  ])(
    "document-intake %s gives the same NOT_FOUND as a missing ID",
    async (_name, cross, missing) => {
      const crossResult = await cross();
      expect(crossResult).toEqual(await missing());
      expect(crossResult.ok ? "" : crossResult.error.code).toBe("NOT_FOUND");
    },
  );

  it("leaves the owner's file untouched by the other session's attempts", async () => {
    expect(await env.c.documentIntake.receivedOffset({ sessionId: owner, fileId })).toEqual({
      ok: true,
      value: { offset: (await readFixture("skeleton-bill.pdf")).byteLength },
    });
    // The owner's file is still there and still its own (document-intake keeps its bytes in its
    // own byte store, not in the stand-in's temporary folders, since code-generation Step 50).
    const listing = await env.c.documentIntake.listFiles(owner);
    expect(listing.ok && listing.value.files.map((f) => f.fileId)).toEqual([fileId]);
  });

  it("gives the other session nothing of the owner's pages, case, progress or report", async () => {
    await env.c.caseProcessing.startJob({ sessionId: owner, from: "read" });
    await env.c.caseProcessing.jobSettled(owner);
    const fresh = await openSession(env.c);
    const pairs = await Promise.all([
      [
        await env.c.documentIntake.pagesToProcess(other),
        await env.c.documentIntake.pagesToProcess(fresh),
      ],
      [await env.c.billAnalysis.viewCase(other), await env.c.billAnalysis.viewCase(fresh)],
      [await env.c.billAnalysis.viewLines(other), await env.c.billAnalysis.viewLines(fresh)],
      [await env.c.caseProcessing.progress(other), await env.c.caseProcessing.progress(fresh)],
      [await reportOf(env.c, other), await reportOf(env.c, fresh)],
      [await env.c.findingsReport.firstLook(other), await env.c.findingsReport.firstLook(fresh)],
    ]);
    for (const [crossResult, missingResult] of pairs) expect(crossResult).toEqual(missingResult);
    expect((await env.c.billAnalysis.viewCase(owner)).ok).toBe(true);
  });
});

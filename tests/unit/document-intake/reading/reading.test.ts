// Business-logic tests for reading results and re-uploads (code-generation Step 47; W8, W9, W12;
// BR4.3 to BR4.5, BR6.3, BR6.5, BR7.1 to BR7.4, BR7.7; S13 to S17) and the first form of
// `releaseOriginal`. The in-memory profile with the scripted fake renderer; every page and printed
// title is made up here.
import type { FileId, PageId, SessionId } from "@/contracts/types/ids";
import type { PagePrompt } from "@/contracts/types/shapes";
import { captureLogs, type CapturedLogs } from "../../contracts/harness/logCapture";
import {
  okRun,
  outcomeRun,
  OTHER_SESSION,
  SESSION,
  setUp,
  syntheticFile,
  type Harness,
} from "../uploads/harness";

let seed = 100;

/** Uploads and completes a file the fake cuts into `pages` pages; answers its ID and page IDs. */
async function cutFile(
  h: Harness,
  pages: number,
  more: { groupingKey?: string; format?: "pdf" | "jpeg"; sessionId?: SessionId } = {},
): Promise<{ fileId: FileId; pageIds: PageId[] }> {
  h.state.script = okRun(pages, "", more.format ?? "pdf");
  seed += 1;
  const fileId = await h.upload(syntheticFile(more.format ?? "pdf", 900, seed), {
    ...(more.groupingKey ? { groupingKey: more.groupingKey } : { groupingKey: `g${seed}` }),
    ...(more.sessionId ? { sessionId: more.sessionId } : {}),
  });
  const done = await h.complete(fileId, more.sessionId ?? SESSION);
  if (!done.ok) throw new Error(`complete: ${done.error.code}`);
  const pageIds = (await h.pagesOf(fileId, more.sessionId ?? SESSION)).map((p) => p.pageId);
  return { fileId, pageIds };
}

type Result = Parameters<Harness["service"]["recordReadResults"]>[0];
const read = (
  h: Harness,
  pageId: PageId,
  more: Omit<Partial<Result>, "sessionId" | "pageId"> = {},
) =>
  h.service.recordReadResults({
    sessionId: SESSION,
    pageId,
    readState: "read",
    legibility: 0.9,
    contentFound: true,
    ...more,
  } as Result);

/** Reads every page with "n of total" printed, in the given printed numbers. */
async function readPrinted(h: Harness, pageIds: PageId[], printed: number[], total: number) {
  for (const [i, pageId] of pageIds.entries()) {
    const r = await read(h, pageId, { pageOfPage: { current: printed[i], total } });
    if (!r.ok) throw new Error(`result: ${r.error.code}`);
  }
}

const prompts = async (h: Harness): Promise<PagePrompt[]> => {
  const c = await h.service.checklist(SESSION);
  if (!c.ok) throw new Error("checklist");
  return c.value.pagePrompts;
};

/**
 * Re-uploads one page: a one-page file replacing `pageId`, or a longer one, which the renderer
 * (asked for at most one page) answers as too many pages.
 */
async function reupload(h: Harness, pageId: PageId, pages = 1) {
  h.state.script = pages === 1 ? okRun(1) : outcomeRun("too-many-pages");
  seed += 1;
  const file = syntheticFile("pdf", 700, seed);
  const a = await h.announce(file, { replacesPageId: pageId });
  if (!a.ok) return { announced: a };
  const sent = await h.send(a.value.fileId, file);
  if (!sent.ok) throw new Error("send");
  return { announced: a, completed: await h.complete(a.value.fileId), fileId: a.value.fileId };
}

let logs: CapturedLogs;
beforeEach(() => {
  logs = captureLogs();
});
afterEach(() => logs.stop());

describe("pagesToProcess and pageImage (W8)", () => {
  it("answers the pages of complete files, by document and page, with document and type", async () => {
    const h = setUp();
    await h.stage();
    const a = await cutFile(h, 2);
    const b = await cutFile(h, 1);
    const answer = await h.service.pagesToProcess(SESSION);
    expect(answer.ok && answer.value.map((p) => [p.fileId, p.pageNumber])).toEqual([
      [a.fileId, 1],
      [a.fileId, 2],
      [b.fileId, 1],
    ]);
    expect(answer.ok && answer.value[0]).toMatchObject({
      pageId: a.pageIds[0],
      documentType: "unclassified-bill",
    });
    expect(answer.ok && typeof answer.value[0].documentId).toBe("string");
  });

  it("leaves out a file still being received or locked", async () => {
    const h = setUp();
    await h.stage();
    const a = await cutFile(h, 1);
    await h.announce(syntheticFile("pdf", 900, 999));
    const answer = await h.service.pagesToProcess(SESSION);
    expect(answer.ok && answer.value.map((p) => p.fileId)).toEqual([a.fileId]);
  });

  it("answers the held part of a page and NOT_FOUND for another session's page", async () => {
    const h = setUp();
    await h.stage();
    const a = await cutFile(h, 2);
    const image = await h.service.pageImage({ sessionId: SESSION, pageId: a.pageIds[1] });
    expect(image.ok && image.value).toEqual(new Uint8Array(65).fill(2));
    await h.stage(OTHER_SESSION);
    const other = await h.service.pageImage({ sessionId: OTHER_SESSION, pageId: a.pageIds[1] });
    expect(!other.ok && other.error.code).toBe("NOT_FOUND");
  });

  it("answers STORE_UNAVAILABLE when the part cannot be read", async () => {
    const h = setUp();
    await h.stage();
    const a = await cutFile(h, 1);
    h.bytes.failNext("getBytes");
    const image = await h.service.pageImage({ sessionId: SESSION, pageId: a.pageIds[0] });
    expect(!image.ok && image.error.code).toBe("STORE_UNAVAILABLE");
  });
});

describe("recordReadResults (W9)", () => {
  it("keeps a page's result and replaces it whole with a later one", async () => {
    const h = setUp();
    await h.stage();
    const a = await cutFile(h, 2);
    await read(h, a.pageIds[0], { pageOfPage: { current: 1, total: 2 } });
    await read(h, a.pageIds[0], { readState: "unreadable", legibility: 0.2 });
    const [page] = await h.pagesOf(a.fileId);
    expect(page).toMatchObject({ readState: "unreadable", legibility: 0.2 });
    expect(page.printedPage).toBeUndefined();
    expect(page.reuploadRequested).toBe(true);
  });

  it("answers NOT_FOUND for an unknown page", async () => {
    const h = setUp();
    await h.stage();
    await cutFile(h, 1);
    const answer = await read(h, `pag_${"Z".repeat(22)}` as PageId);
    expect(!answer.ok && answer.error.code).toBe("NOT_FOUND");
  });

  it("refuses a result once the file was released, changing nothing", async () => {
    const h = setUp();
    await h.stage();
    const a = await cutFile(h, 1);
    await read(h, a.pageIds[0]);
    expect((await h.service.releaseOriginal({ sessionId: SESSION, fileId: a.fileId })).ok).toBe(
      true,
    );
    const before = await h.pagesOf(a.fileId);
    const answer = await read(h, a.pageIds[0], { readState: "unreadable" });
    expect(!answer.ok && answer.error.code).toBe("VALIDATION_FAILED");
    expect(await h.pagesOf(a.fileId)).toEqual(before);
  });

  it("refines the type from the printed title on page 1 once the document is read, and drops the text", async () => {
    const h = setUp();
    await h.stage();
    const a = await cutFile(h, 2);
    await read(h, a.pageIds[0], { printedTitle: "FINAL BILL" });
    expect((await h.record(a.fileId))?.documentType).toBe("unclassified-bill");
    await read(h, a.pageIds[1]);
    expect(await h.record(a.fileId)).toMatchObject({
      documentType: "final-bill",
      typeSource: "printed-title",
    });
    expect(JSON.stringify(await h.pagesOf(a.fileId))).not.toContain("FINAL");
    expect(logs.raw()).not.toContain("FINAL");
  });

  it("flags a file with no hospital content and raises the not-a-hospital-document prompt", async () => {
    const h = setUp();
    await h.stage();
    const a = await cutFile(h, 1);
    await read(h, a.pageIds[0], { contentFound: false });
    expect(await h.record(a.fileId)).toMatchObject({ notAHospitalDocument: true });
    expect(await prompts(h)).toEqual([
      expect.objectContaining({ prompt: "not-a-hospital-document", fileId: a.fileId }),
    ]);
    expect((await h.service.keepFile({ sessionId: SESSION, fileId: a.fileId })).ok).toBe(true);
    expect((await prompts(h)).map((p) => p.prompt)).not.toContain("not-a-hospital-document");
  });
});

describe("the page prompts and re-uploads (S13 to S17)", () => {
  it("S13: names the missing page 3 of a 7-page bill", async () => {
    const h = setUp();
    await h.stage();
    const a = await cutFile(h, 6);
    await readPrinted(h, a.pageIds, [1, 2, 4, 5, 6, 7], 7);
    expect(await prompts(h)).toEqual([
      expect.objectContaining({ prompt: "missing-page", missingPageNumbers: [3] }),
      expect.objectContaining({ prompt: "confirm-type" }),
    ]);
  });

  it("S14: an unreadable page is asked for again before any missing page is named", async () => {
    const h = setUp();
    await h.stage();
    const a = await cutFile(h, 3);
    await read(h, a.pageIds[0], { pageOfPage: { current: 1, total: 4 } });
    await read(h, a.pageIds[1], { readState: "unreadable", legibility: 0.05 });
    await read(h, a.pageIds[2], { pageOfPage: { current: 3, total: 4 } });
    const list = await prompts(h);
    expect(list[0]).toMatchObject({ prompt: "unreadable", pageId: a.pageIds[1], pageNumber: 2 });
    expect(list.map((p) => p.prompt)).not.toContain("missing-page");
    // Going on without it names the missing numbers that are left (BR7.7).
    await h.service.skipReupload({ sessionId: SESSION, pageId: a.pageIds[1] });
    const after = await prompts(h);
    expect(after.map((p) => p.prompt)).not.toContain("unreadable");
    expect(after).toContainEqual(
      expect.objectContaining({ prompt: "missing-page", missingPageNumbers: [2, 4] }),
    );
  });

  it("S15: shuffled photos are put in printed order with an out-of-order prompt", async () => {
    const h = setUp();
    await h.stage();
    const photos = [];
    for (let i = 0; i < 3; i += 1)
      photos.push(await cutFile(h, 1, { groupingKey: "ph", format: "jpeg" }));
    await readPrinted(h, [photos[0].pageIds[0]], [3], 3);
    await readPrinted(h, [photos[1].pageIds[0]], [1], 3);
    await readPrinted(h, [photos[2].pageIds[0]], [2], 3);
    expect(await prompts(h)).toContainEqual(
      expect.objectContaining({ prompt: "out-of-order", orderUsed: [1, 2, 3] }),
    );
    const order = await h.service.pagesToProcess(SESSION);
    expect(order.ok && order.value.map((p) => p.pageId)).toEqual([
      photos[1].pageIds[0],
      photos[2].pageIds[0],
      photos[0].pageIds[0],
    ]);
  });

  it("S16: a re-upload is accepted at 20 files and 60 pages and stands in the old page's place", async () => {
    const h = setUp();
    await h.stage();
    const first = await cutFile(h, 3);
    for (let i = 0; i < 18; i += 1) await cutFile(h, 3);
    const last = await cutFile(h, 3);
    await read(h, first.pageIds[1], { readState: "unreadable" });
    const r = await reupload(h, first.pageIds[1]);
    expect(r.announced.ok).toBe(true);
    expect(r.completed?.ok).toBe(true);
    const order = await h.service.pagesToProcess(SESSION);
    if (!order.ok) throw new Error("order");
    expect(order.value).toHaveLength(60);
    expect(order.value[1]).toMatchObject({ fileId: r.fileId, pageNumber: 1 });
    expect(order.value.map((p) => p.pageId)).not.toContain(first.pageIds[1]);
    expect(order.value.at(-1)?.fileId).toBe(last.fileId);
    expect((await prompts(h)).map((p) => p.prompt)).not.toContain("unreadable");
  });

  it("S16: a re-upload is refused for a page that was not asked for", async () => {
    const h = setUp();
    await h.stage();
    const a = await cutFile(h, 2);
    await read(h, a.pageIds[0]);
    const r = await reupload(h, a.pageIds[0]);
    expect(!r.announced.ok && r.announced.error.code).toBe("VALIDATION_FAILED");
  });

  it("S17: a 3-page replacement is refused and the prompt stays", async () => {
    const h = setUp();
    await h.stage();
    const a = await cutFile(h, 2);
    await read(h, a.pageIds[0], { readState: "unreadable" });
    const r = await reupload(h, a.pageIds[0], 3);
    expect(r.completed && !r.completed.ok && r.completed.error.code).toBe(
      "REPLACEMENT_NOT_ONE_PAGE",
    );
    expect(await h.record(r.fileId!)).toMatchObject({ uploadState: "refused" });
    expect(await prompts(h)).toContainEqual(
      expect.objectContaining({ prompt: "unreadable", pageId: a.pageIds[0] }),
    );
  });

  it("S17: a read failure asks for the page again with the read-failed prompt", async () => {
    const h = setUp();
    await h.stage();
    const a = await cutFile(h, 2);
    await read(h, a.pageIds[0]);
    await h.service.recordReadResults({
      sessionId: SESSION,
      pageId: a.pageIds[1],
      readState: "failed",
    });
    expect(await prompts(h)).toContainEqual(
      expect.objectContaining({ prompt: "read-failed", pageId: a.pageIds[1], pageNumber: 2 }),
    );
  });

  it("two re-uploads of one page at the same time give one ALREADY_UPLOADED", async () => {
    const h = setUp();
    await h.stage();
    const a = await cutFile(h, 1);
    await read(h, a.pageIds[0], { readState: "unreadable" });
    const one = syntheticFile("pdf", 600, 501);
    const two = syntheticFile("pdf", 600, 502);
    const answers = await Promise.all([
      h.announce(one, { replacesPageId: a.pageIds[0] }),
      h.announce(two, { replacesPageId: a.pageIds[0] }),
    ]);
    const refused = answers.filter((x) => !x.ok);
    expect(answers.filter((x) => x.ok)).toHaveLength(1);
    expect(refused).toHaveLength(1);
    expect(!refused[0].ok && refused[0].error.code).toBe("ALREADY_UPLOADED");
  });

  it("skipReupload refuses a page not asked for and answers NOT_FOUND for an unknown one", async () => {
    const h = setUp();
    await h.stage();
    const a = await cutFile(h, 1);
    await read(h, a.pageIds[0]);
    const notAsked = await h.service.skipReupload({ sessionId: SESSION, pageId: a.pageIds[0] });
    expect(!notAsked.ok && notAsked.error.code).toBe("VALIDATION_FAILED");
    const unknown = await h.service.skipReupload({
      sessionId: SESSION,
      pageId: `pag_${"Q".repeat(22)}` as PageId,
    });
    expect(!unknown.ok && unknown.error.code).toBe("NOT_FOUND");
  });

  it("skipping twice is the same as once", async () => {
    const h = setUp();
    await h.stage();
    const a = await cutFile(h, 1);
    await read(h, a.pageIds[0], { readState: "unreadable" });
    expect((await h.service.skipReupload({ sessionId: SESSION, pageId: a.pageIds[0] })).ok).toBe(
      true,
    );
    expect((await h.service.skipReupload({ sessionId: SESSION, pageId: a.pageIds[0] })).ok).toBe(
      true,
    );
    const [page] = await h.pagesOf(a.fileId);
    expect(page).toMatchObject({ reuploadSkipped: true, reuploadRequested: false });
  });
});

describe("releaseOriginal, first form", () => {
  it("deletes the file's parts, marks it released and answers deleted again", async () => {
    const h = setUp();
    await h.stage();
    const a = await cutFile(h, 2);
    expect(h.bytes.keysOf(SESSION, a.fileId)).toHaveLength(2);
    const first = await h.service.releaseOriginal({ sessionId: SESSION, fileId: a.fileId });
    expect(first.ok && first.value).toEqual({ deleted: true });
    expect(h.bytes.keysOf(SESSION, a.fileId)).toEqual([]);
    expect(await h.record(a.fileId)).toMatchObject({ uploadState: "released" });
    expect((await h.service.releaseOriginal({ sessionId: SESSION, fileId: a.fileId })).ok).toBe(
      true,
    );
    const image = await h.service.pageImage({ sessionId: SESSION, pageId: a.pageIds[0] });
    expect(!image.ok && image.error.code).toBe("NOT_FOUND");
  });

  it("refuses a file that was never cut and keeps it when the delete fails", async () => {
    const h = setUp();
    await h.stage();
    const file = syntheticFile("pdf", 900, 777);
    const announced = await h.announce(file);
    if (!announced.ok) throw new Error("announce");
    const notRead = await h.service.releaseOriginal({
      sessionId: SESSION,
      fileId: announced.value.fileId,
    });
    expect(!notRead.ok && notRead.error.code).toBe("VALIDATION_FAILED");
    const a = await cutFile(h, 1);
    h.bytes.failNext("deleteKeys", "always");
    const failed = await h.service.releaseOriginal({ sessionId: SESSION, fileId: a.fileId });
    expect(!failed.ok && failed.error.code).toBe("STORE_UNAVAILABLE");
    expect(await h.record(a.fileId)).toMatchObject({ uploadState: "complete" });
    h.bytes.heal();
  });
});

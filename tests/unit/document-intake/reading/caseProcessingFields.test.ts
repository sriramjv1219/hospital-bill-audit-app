// case-processing code-generation Step 16: document-intake's side of change note CN-CP3 (each page
// to process names its source, PDF or photo) and NFR8.4 (a released file's pages with no recorded
// result are offered for re-upload). The in-memory profile with the scripted fake renderer; every
// file and page is made up here.
import type { FileId, PageId } from "@/contracts/types/ids";
import type { PagePrompt } from "@/contracts/types/shapes";
import { captureLogs, type CapturedLogs } from "../../contracts/harness/logCapture";
import { okRun, SESSION, setUp, syntheticFile, type Harness } from "../uploads/harness";

let seed = 700;

async function cutFile(
  h: Harness,
  pages: number,
  format: "pdf" | "jpeg" = "pdf",
): Promise<{ fileId: FileId; pageIds: PageId[] }> {
  h.state.script = okRun(pages, "", format);
  seed += 1;
  const fileId = await h.upload(syntheticFile(format, 900, seed), { groupingKey: `g${seed}` });
  const done = await h.complete(fileId, SESSION);
  if (!done.ok) throw new Error(`complete: ${done.error.code}`);
  const pageIds = (await h.pagesOf(fileId, SESSION)).map((p) => p.pageId);
  return { fileId, pageIds };
}

const read = (h: Harness, pageId: PageId) =>
  h.service.recordReadResults({
    sessionId: SESSION,
    pageId,
    readState: "read",
    legibility: 0.9,
    contentFound: true,
  });

const prompts = async (h: Harness): Promise<PagePrompt[]> => {
  const c = await h.service.checklist(SESSION);
  if (!c.ok) throw new Error("checklist");
  return c.value.pagePrompts;
};

let logs: CapturedLogs;
beforeEach(() => {
  logs = captureLogs();
});
afterEach(() => logs.stop());

describe("pagesToProcess names each page's source (CN-CP3)", () => {
  it("answers source pdf for every page of a PDF", async () => {
    const h = setUp();
    await h.stage();
    const a = await cutFile(h, 2, "pdf");
    const answer = await h.service.pagesToProcess(SESSION);
    expect(
      answer.ok && answer.value.filter((p) => p.fileId === a.fileId).map((p) => p.source),
    ).toEqual(["pdf", "pdf"]);
  });

  it("answers source image for a photographed page, next to a PDF's pdf", async () => {
    const h = setUp();
    await h.stage();
    const pdf = await cutFile(h, 1, "pdf");
    const photo = await cutFile(h, 1, "jpeg");
    const answer = await h.service.pagesToProcess(SESSION);
    const sources = answer.ok
      ? Object.fromEntries(answer.value.map((p) => [p.fileId, p.source]))
      : {};
    expect(sources).toEqual({ [pdf.fileId]: "pdf", [photo.fileId]: "image" });
  });
});

describe("a released file's unrecorded pages are offered again (NFR8.4)", () => {
  it("offers the one unrecorded page of a released file with the read-failed prompt, and accepts its re-upload", async () => {
    const h = setUp();
    await h.stage();
    const a = await cutFile(h, 2);
    expect((await read(h, a.pageIds[0])).ok).toBe(true);
    const released = await h.service.releaseOriginal({ sessionId: SESSION, fileId: a.fileId });
    expect(released.ok).toBe(true);
    const offered = (await prompts(h)).filter((p) => p.prompt === "read-failed");
    expect(offered.map((p) => p.pageId)).toEqual([a.pageIds[1]]);
    seed += 1;
    h.state.script = okRun(1);
    const replacement = await h.announce(syntheticFile("pdf", 700, seed), {
      replacesPageId: a.pageIds[1],
    });
    expect(replacement.ok).toBe(true);
    const notAsked = await h.announce(syntheticFile("pdf", 700, seed + 1), {
      replacesPageId: a.pageIds[0],
    });
    expect(notAsked.ok).toBe(false);
  });

  it("offers nothing for a released file whose every page has a recorded result", async () => {
    const h = setUp();
    await h.stage();
    const a = await cutFile(h, 2);
    for (const pageId of a.pageIds) expect((await read(h, pageId)).ok).toBe(true);
    expect((await h.service.releaseOriginal({ sessionId: SESSION, fileId: a.fileId })).ok).toBe(
      true,
    );
    expect((await prompts(h)).filter((p) => a.pageIds.includes(p.pageId as PageId))).toEqual([]);
    const skip = await h.service.skipReupload({ sessionId: SESSION, pageId: a.pageIds[1] });
    expect(!skip.ok && skip.error.code).toBe("VALIDATION_FAILED");
  });

  it("lets the family skip the unrecorded page of a released file", async () => {
    const h = setUp();
    await h.stage();
    const a = await cutFile(h, 1);
    expect((await h.service.releaseOriginal({ sessionId: SESSION, fileId: a.fileId })).ok).toBe(
      true,
    );
    expect((await prompts(h)).map((p) => [p.prompt, p.pageId])).toContainEqual([
      "read-failed",
      a.pageIds[0],
    ]);
    expect((await h.service.skipReupload({ sessionId: SESSION, pageId: a.pageIds[0] })).ok).toBe(
      true,
    );
    expect((await prompts(h)).filter((p) => p.pageId === a.pageIds[0])).toEqual([]);
  });
});

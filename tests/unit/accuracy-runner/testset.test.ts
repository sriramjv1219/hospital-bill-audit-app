// Steps 5 and 6: reading the test set safely (security-design.md sections 2.2 and 3; NFR7.3,
// NFR16.2, NFR7.12 of rules-access). Every folder is made up under the system temp directory.
import { execFileSync } from "node:child_process";
import * as fsPromises from "node:fs/promises";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { FIXTURE_SNAPSHOT } from "@/units/bill-analysis/fixtures/snapshot";
import { encodeSnapshotFile } from "@/units/rules-access/library/snapshotFile";
import { readManifest } from "@/units/accuracy-runner/shared/manifest";
import { sha256Hex } from "@/units/accuracy-runner/shared/files";
import {
  billDir,
  listedBills,
  readBillFiles,
} from "@/units/accuracy-runner/runner/testset/billFiles";
import { isMacFile, listBillFolder } from "@/units/accuracy-runner/runner/testset/listing";
import { checkModelFiles } from "@/units/accuracy-runner/runner/testset/modelLock";
import { MAX_PAGE_BYTES, pageProblem } from "@/units/accuracy-runner/runner/testset/pages";
import { loadSnapshot, loadSnapshotBytes } from "@/units/accuracy-runner/runner/testset/snapshot";
import { renderMultiPagePdf, renderPage } from "@/scripts/synthetic-bills/render";
import { PAGES } from "@/scripts/synthetic-bills/bills";
import * as S from "./samples";

let tmp: string;
beforeEach(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), "accuracy-testset-"));
});
afterEach(async () => {
  jest.restoreAllMocks();
  await rm(tmp, { recursive: true, force: true });
});

const put = async (file: string, content: string | Uint8Array = "x") => {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, content);
};
const json = (v: unknown) => JSON.stringify(v);
const pdfPage = renderPage(PAGES[0]);

describe("listing a bill folder (section 2.2)", () => {
  it("lists regular files sorted, with / separators", async () => {
    const dir = path.join(tmp, "bill");
    await put(path.join(dir, "pages/page-01.pdf"));
    await put(path.join(dir, "answer-key.json"));
    expect(await listBillFolder(dir)).toEqual({
      ok: true,
      files: ["answer-key.json", "pages/page-01.pdf"],
      macFilesSkipped: 0,
    });
  });

  it("refuses a link to a file and never follows it", async () => {
    const dir = path.join(tmp, "bill");
    await put(path.join(tmp, "outside.json"));
    await mkdir(dir);
    await symlink(path.join(tmp, "outside.json"), path.join(dir, "answer-key.json"));
    expect(await listBillFolder(dir)).toEqual({ ok: false, reason: "not-regular-file" });
  });

  it("refuses a folder link inside the bill and a bill folder that is itself a link", async () => {
    const real = path.join(tmp, "real");
    await put(path.join(real, "pages/page-01.pdf"));
    const dir = path.join(tmp, "bill");
    await mkdir(dir);
    await symlink(path.join(real, "pages"), path.join(dir, "pages"));
    expect(await listBillFolder(dir)).toEqual({ ok: false, reason: "not-regular-file" });
    await symlink(real, path.join(tmp, "linked"));
    expect(await listBillFolder(path.join(tmp, "linked"))).toEqual({
      ok: false,
      reason: "not-regular-file",
    });
  });

  it("refuses a device-like entry (a named pipe)", async () => {
    const dir = path.join(tmp, "bill");
    await mkdir(path.join(dir, "pages"), { recursive: true });
    execFileSync("mkfifo", [path.join(dir, "pages", "page-01.pdf")]);
    expect(await listBillFolder(dir)).toEqual({ ok: false, reason: "not-regular-file" });
  });

  it("skips .DS_Store and ._ files at any depth, and counts them", async () => {
    const dir = path.join(tmp, "bill");
    await put(path.join(dir, "answer-key.json"));
    await put(path.join(dir, ".DS_Store"));
    await put(path.join(dir, "pages/._page-01.pdf"));
    await put(path.join(dir, "pages/.DS_Store"));
    expect(await listBillFolder(dir)).toEqual({
      ok: true,
      files: ["answer-key.json"],
      macFilesSkipped: 3,
    });
    expect([".DS_Store", "._x", "x.DS_Store", "a._b"].map(isMacFile)).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });

  it("reports a missing folder as missing-file", async () => {
    expect(await listBillFolder(path.join(tmp, "none"))).toEqual({
      ok: false,
      reason: "missing-file",
    });
  });
});

describe("only listed bills are opened (NFR16.2)", () => {
  it("never opens an unlisted bill folder", async () => {
    await put(path.join(tmp, "bills", S.BILL_A, "answer-key.json"));
    const unlisted = path.join(tmp, "bills", S.BILL_C);
    await put(path.join(unlisted, "answer-key.json"));
    // Opening the unlisted folder at all would now fail with a permission error.
    await fsPromises.chmod(unlisted, 0o000);
    try {
      await expect(listBillFolder(unlisted)).rejects.toThrow();
      const read = readManifest(new TextEncoder().encode(json(S.manifest([S.BILL_A]))));
      if (!read.ok) throw new Error("manifest");
      const ids = listedBills(read.manifest);
      expect(ids).toEqual([S.BILL_A]);
      for (const id of ids) {
        const listing = await listBillFolder(billDir(tmp, id));
        expect(listing).toEqual({ ok: true, files: ["answer-key.json"], macFilesSkipped: 0 });
        if (listing.ok) await readBillFiles(billDir(tmp, id), id, listing.files);
      }
    } finally {
      await fsPromises.chmod(unlisted, 0o700);
    }
  });
});

describe("page limits (section 3; bill-analysis NFR7.4)", () => {
  it("accepts a one-page PDF and a PNG", () => {
    const photo = PAGES.find((p) => p.format === "photo")!;
    expect(pageProblem("pages/page-01.pdf", pdfPage)).toBeUndefined();
    expect(pageProblem("pages/page-01.png", renderPage(photo))).toBeUndefined();
  });

  it("refuses a two-page PDF, an oversize page, an empty page and a page of the wrong kind", () => {
    expect(pageProblem("pages/page-01.pdf", renderMultiPagePdf([PAGES[0], PAGES[1]]))).toBe(
      "not-one-page",
    );
    const big = new Uint8Array(MAX_PAGE_BYTES + 1);
    big.set(pdfPage.subarray(0, 8));
    expect(pageProblem("pages/page-01.pdf", big)).toBe("too-large");
    expect(pageProblem("pages/page-01.pdf", new Uint8Array(0))).toBe("empty");
    expect(pageProblem("pages/page-01.png", pdfPage)).toBe("not-an-image");
    expect(pageProblem("pages/page-01.pdf", new Uint8Array([1, 2, 3]))).toBe("not-a-pdf");
    expect(pageProblem("pages/page-01.gif", pdfPage)).toBe("unknown-kind");
  });
});

describe("reading the files of a proven bill (section 3)", () => {
  const writeBill = async (dir: string, overrides: Record<string, unknown> = {}) => {
    const files: Record<string, unknown> = {
      "answer-key.json": S.answerKey(),
      "labelled-bill.json": S.labelledFile(),
      "coverage.json": S.coverage(),
      ...overrides,
    };
    for (const [name, value] of Object.entries(files)) await put(path.join(dir, name), json(value));
    await put(path.join(dir, "pages/page-01.pdf"), pdfPage);
  };
  const FILES = ["answer-key.json", "coverage.json", "labelled-bill.json", "pages/page-01.pdf"];

  it("reads a bill whose files pass their schemas and limits", async () => {
    const dir = path.join(tmp, "bill");
    await writeBill(dir);
    const read = await readBillFiles(dir, S.BILL_A, FILES);
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.pages.map((p) => p.pageNumber)).toEqual([1]);
  });

  it("gives bad-file with the failing path, never the value", async () => {
    const dir = path.join(tmp, "bill");
    const key = S.answerKey();
    (key.pages[0].lines[0] as Record<string, unknown>).note = "Canary line item omega";
    await writeBill(dir, { "answer-key.json": key });
    const read = await readBillFiles(dir, S.BILL_A, FILES);
    expect(read).toEqual({ ok: false, reason: "bad-file", path: "answerKey.pages[0].lines[0]" });
    expect(JSON.stringify(read)).not.toContain("Canary");
  });

  it("refuses files of another bill, unreadable JSON, and page files the key does not name", async () => {
    const dir = path.join(tmp, "bill");
    await writeBill(dir, { "coverage.json": { ...S.coverage(), testBillId: S.BILL_B } });
    expect(await readBillFiles(dir, S.BILL_A, FILES)).toMatchObject({
      path: "coverage.testBillId",
    });
    await put(path.join(dir, "coverage.json"), "{not json");
    expect(await readBillFiles(dir, S.BILL_A, FILES)).toMatchObject({ path: "coverage(file)" });
    await writeBill(dir);
    expect(
      await readBillFiles(dir, S.BILL_A, [...FILES, "pages/page-02.pdf"].sort()),
    ).toMatchObject({ path: "answerKey.pages" });
  });

  it("refuses a page over the limits", async () => {
    const dir = path.join(tmp, "bill");
    await writeBill(dir);
    await put(path.join(dir, "pages/page-01.pdf"), renderMultiPagePdf([PAGES[0], PAGES[1]]));
    expect(await readBillFiles(dir, S.BILL_A, FILES)).toEqual({
      ok: false,
      reason: "bad-file",
      path: "pages[0]",
    });
  });
});

describe("the rule snapshot (section 3; C13 loadSnapshotFile)", () => {
  const file = () => encodeSnapshotFile(FIXTURE_SNAPSHOT);

  it("loads a valid snapshot file through rules-access", async () => {
    const read = await loadSnapshotBytes(file());
    expect(read.ok).toBe(true);
    if (read.ok) expect(read.snapshot.ruleLibraryVersion).toBe("fixture-1");
  });

  it("gives bad-snapshot for a damaged file, an unknown version and a missing file", async () => {
    const damaged = file();
    const at = new TextDecoder().decode(damaged).indexOf("fixture-1");
    damaged[at] = "g".charCodeAt(0);
    expect(await loadSnapshotBytes(damaged)).toEqual({ ok: false, reason: "bad-snapshot" });
    const text = new TextDecoder()
      .decode(file())
      .replace('"schemaVersion":1,"snapshot"', '"schemaVersion":2,"snapshot"');
    expect(await loadSnapshotBytes(new TextEncoder().encode(text))).toEqual({
      ok: false,
      reason: "bad-snapshot",
    });
    expect(await loadSnapshot(path.join(tmp, "none.json"))).toEqual({
      ok: false,
      reason: "bad-snapshot",
    });
  });

  it("reads the file from the given path", async () => {
    await put(path.join(tmp, "snapshot.json"), file());
    expect((await loadSnapshot(path.join(tmp, "snapshot.json"))).ok).toBe(true);
  });
});

describe("the model checksum check (section 1; bill-analysis TS-8)", () => {
  const setUp = async (content = "model bytes") => {
    const modules = path.join(tmp, "node_modules");
    await put(path.join(modules, "@tesseract.js-data/eng/eng.traineddata.gz"), content);
    await put(path.join(modules, "pdfjs-dist/package.json"), "{}");
    const lock = {
      schemaVersion: 1,
      notice: "synthetic lock for a test",
      files: [
        {
          package: "pdfjs-dist",
          path: "package.json",
          sha256: sha256Hex(new TextEncoder().encode("{}")),
        },
        {
          package: "@tesseract.js-data/eng",
          path: "eng.traineddata.gz",
          sha256: sha256Hex(new TextEncoder().encode("model bytes")),
        },
      ],
    };
    await put(path.join(tmp, "lock.json"), json(lock));
    return { lock: path.join(tmp, "lock.json"), modules };
  };

  it("returns the checksum set, sorted, when every file matches", async () => {
    const { lock, modules } = await setUp();
    const checked = await checkModelFiles(lock, modules);
    expect(checked.ok).toBe(true);
    if (checked.ok) {
      expect(Object.keys(checked.checksums)).toEqual([
        "@tesseract.js-data/eng/eng.traineddata.gz",
        "pdfjs-dist/package.json",
      ]);
    }
  });

  it("stops on a changed model file, a missing file and a damaged lock file", async () => {
    const changed = await setUp("changed model bytes");
    expect(await checkModelFiles(changed.lock, changed.modules)).toEqual({
      ok: false,
      reason: "model-checksum-mismatch",
    });
    await rm(path.join(changed.modules, "pdfjs-dist/package.json"));
    expect((await checkModelFiles(changed.lock, changed.modules)).ok).toBe(false);
    await put(changed.lock, "{oops");
    expect((await checkModelFiles(changed.lock, changed.modules)).ok).toBe(false);
    await put(changed.lock, json({ schemaVersion: 1, files: [] }));
    expect((await checkModelFiles(changed.lock, changed.modules)).ok).toBe(false);
  });
});

// Step 12: the reader-trial helpers: accuracy against answer keys, the trial table, the
// performance pages, and running the reader program locally (no Docker; isolation is tested in
// tests/reader). Synthetic pages only.
import path from "node:path";
import { accuracyOf } from "@/scripts/lib/reader-accuracy";
import { dockerReaderCommand, runReaderProgram } from "@/scripts/lib/reader-run";
import { runCandidate, trialPages, trialTable } from "@/scripts/reader-trial";
import { performanceBill } from "@/scripts/synthetic-bills/performance";
import { sha256Hex } from "@/scripts/synthetic-bills/render";
import { answerKey, pageBytes, REPO_ROOT } from "../helpers";

jest.setTimeout(120_000);
const READER = [process.execPath, path.join(REPO_ROOT, "reader/src/main.ts")];
const LOCAL = { READER_SOCKET_PROBE: "127.0.0.1:9" };

describe("reader trial helpers", () => {
  it("scores a perfect reading 100% and an empty one 0%", async () => {
    const key = await answerKey("final-bill-p2");
    const reading = {
      headerFields: Object.entries(key.header).map(([field, text]) => ({ field, text })),
      totals: Object.entries(key.totals).map(([field, text]) => ({ field, text })),
      lineItems: key.lines.map((l) => ({
        cells: Object.entries(l).map(([field, text]) => ({ field, text })),
      })),
    };
    const perfect = accuracyOf(reading, key);
    expect(perfect.lines.correct).toBe(perfect.lines.total);
    expect(perfect.values.correct).toBe(perfect.values.total);
    expect(accuracyOf(undefined, key).lines.correct).toBe(0);
  });

  it("counts a line only when its cells are read exactly, with no surplus cell (TS-5)", async () => {
    const key = await answerKey("final-bill-p2");
    const cells = (l: Record<string, string>) =>
      Object.entries(l).map(([field, text]) => ({ field, text }));
    const surplus = accuracyOf(
      { lineItems: key.lines.map((l) => ({ cells: [...cells(l), { field: "note", text: "x" }] })) },
      key,
    );
    expect(surplus.lines).toEqual({ correct: 0, total: key.lines.length });
    const oneShort = accuracyOf(
      { lineItems: key.lines.slice(1).map((l) => ({ cells: cells(l) })) },
      key,
    );
    expect(oneShort.lines).toEqual({ correct: key.lines.length - 1, total: key.lines.length });
  });

  it("scores duplicate key lines read once as one of two (TS-5)", () => {
    const line = { description: "SYNTHETIC ward charge", amount: "100.00" };
    const key = { header: {}, dischargeSummary: {}, totals: {}, lines: [line, { ...line }] };
    const reading = {
      lineItems: [
        {
          cells: Object.entries(line).map(([field, text]) => ({ field, text })),
        },
      ],
    };
    const acc = accuracyOf(reading, key as unknown as Parameters<typeof accuracyOf>[1]);
    expect(acc.lines).toEqual({ correct: 1, total: 2 });
    const twice = accuracyOf(
      { lineItems: [...reading.lineItems, ...reading.lineItems] },
      key as unknown as Parameters<typeof accuracyOf>[1],
    );
    expect(twice.lines).toEqual({ correct: 2, total: 2 });
  });

  it("writes the trial table with the no-network and local-models columns", () => {
    const table = trialTable([
      {
        candidate: "x",
        pages: 1,
        lineAccuracy: 0.5,
        valueAccuracy: 0.75,
        medianPageMs: 3,
        maxPageMs: 4,
        noNetwork: true,
        modelsFromLocalFiles: true,
        isolated: false,
      },
    ]);
    expect(table).toContain("| x | 1 | 50.0% | 75.0% | 3 ms | 4 ms | yes | yes | no |");
    expect(table).toContain("one to one (TS-5)");
  });

  it("runs the reader image with no network, read-only and a memory-backed /tmp", () => {
    const command = dockerReaderCommand("hbc-reader:ci");
    expect(command.join(" ")).toContain("--network none --read-only --tmpfs /tmp");
    expect(command.at(-1)).toBe("hbc-reader:ci");
  });

  it("makes distinct synthetic performance pages", () => {
    const pages = performanceBill("pdf", 3);
    expect(new Set(pages.map(sha256Hex)).size).toBe(3);
    expect(performanceBill("photo", 1)[0][1]).toBe(0x50);
  });

  it("chooses image pages only for an images-only candidate", async () => {
    const all = await trialPages(false);
    const images = await trialPages(true);
    expect(images.length).toBeLessThan(all.length);
    expect(images.every((p) => p.key.format === "photo")).toBe(true);
  });

  it("reads digital PDFs locally through the reader program at full accuracy", async () => {
    const run = await runReaderProgram(READER, [await pageBytes("final-bill-p1")], LOCAL);
    expect(run.hello).toMatchObject({ lockVerified: true, socketBlocked: true });
    const answer = run.pages[0].answer as { reading: Parameters<typeof accuracyOf>[0] };
    const acc = accuracyOf(answer.reading, await answerKey("final-bill-p1"));
    expect(acc.values.correct).toBe(acc.values.total);
  });

  it("runs a whole candidate and reports its self-check", async () => {
    const row = await runCandidate({
      name: "local",
      command: READER,
      imagesOnly: true,
      isolated: false,
      env: LOCAL,
    });
    expect(row).toMatchObject({
      candidate: "local",
      noNetwork: true,
      modelsFromLocalFiles: true,
      isolated: false,
    });
    expect(row.pages).toBeGreaterThan(0);
  });
});

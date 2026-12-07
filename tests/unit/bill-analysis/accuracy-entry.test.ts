// bill-analysis's accuracy operations (C10, change note CN-17; accuracy-runner plan Step 9). Every
// page, bill and reading below is made up for software tests.
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { PageReading } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import type { RetryPolicy } from "@/contracts/server/retry/policies";
import { createBillAnalysis, createBillAnalysisAccuracy } from "@/units/bill-analysis";
import { AccuracyCheckClasses } from "@/contracts/server/schemas/operations";
import { checkClassesOf } from "@/units/bill-analysis/accuracy/accuracyEntry";
import { checkIdOf } from "@/units/bill-analysis/checks/checkIds";
import { CHECK_DEFINITIONS } from "@/units/bill-analysis/checks/definitions";
import { runChecksOnLabelled } from "@/units/bill-analysis/checks/runner";
import { FIXTURE_SNAPSHOT } from "@/units/bill-analysis/fixtures/snapshot";
import { loadApprovedReaders } from "@/units/bill-analysis/reading/approvedReaders";
import { RecordedOutputAdapter } from "@/units/bill-analysis/reading/recordedOutputAdapter";
import { labelledBillOf } from "@/scripts/synthetic-bills/testset/bill";
import { inputsFor } from "@/scripts/synthetic-bills/testset/inputs";
import { REPO_ROOT } from "./helpers";

const FAST: RetryPolicy = {
  name: "bill-reader",
  attemptTimeoutMs: 2_000,
  retries: 2,
  backoffMs: [1, 1],
  jitterMs: 0,
  timeoutCode: "READ_TIMEOUT",
  retryOn: ["READ_TIMEOUT", "SERVICE_UNAVAILABLE", "INTERNAL"],
};

const fixture = (name: string) =>
  readFile(path.join(REPO_ROOT, "tests/fixtures/synthetic", name)).then((b) => new Uint8Array(b));

const at = { page: 1, box: { x: 0.1, y: 0.1, w: 0.5, h: 0.02 } };
const value = (field: string, text: string) => ({ field, text, confidence: 0.9, position: at });

function reading(over: Partial<PageReading> = {}): PageReading {
  return {
    readerName: "recorded-output",
    readerVersion: "1",
    pageNumber: 1,
    legibility: 0.95,
    headerFields: [value("billNumber", "SYN-0001"), value("patientName", "CANARY-NAME-7731")],
    lineItems: [
      { cells: [value("code", "RM001"), value("net", "2,500.00")], position: at },
      { cells: [value("description", "कमरा"), value("net", "10.00")], position: at },
    ],
    totals: [value("grossTotal", "2,510.00")],
    dischargeSummaryFields: [],
    unreadLines: [],
    ...over,
  };
}

const engineOf = (answer: () => Promise<ReturnType<typeof ok> | ReturnType<typeof fail>>) => ({
  name: "recorded-output",
  readPage: jest.fn(answer),
});

function unitWith(engine: { name: string; readPage: (i: never) => Promise<unknown> }) {
  const made = createBillAnalysisAccuracy({
    engine: engine as never,
    readers: ["recorded-output"],
    tier: "code-tests",
    retryPolicy: FAST,
  });
  if (!made.ok) throw new Error(made.error.code);
  return made.value;
}

const PDF = new Uint8Array(Buffer.from("%PDF-1.4\nsynthetic\n"));
const page = (pageImage: Uint8Array = PDF) => ({
  pageImage,
  pageNumber: 1,
  documentType: "final-bill",
});

describe("checkLabelledBill", () => {
  const unit = () => {
    const made = createBillAnalysisAccuracy();
    if (!made.ok) throw new Error(made.error.code);
    return made.value;
  };

  it("gives the same outcomes as the existing runChecksOnLabelled, with no store or reader", async () => {
    for (let i = 0; i < 7; i += 1) {
      const labelledBill = labelledBillOf(inputsFor(5, i)).labelledBill;
      const input = { labelledBill, snapshot: FIXTURE_SNAPSHOT };
      const viaEntry = await unit().checkLabelledBill(input);
      expect(viaEntry).toEqual(runChecksOnLabelled(input));
      expect(viaEntry.ok).toBe(true);
    }
  });

  it("gives the same outcomes as the facade's runChecksOnLabelled", async () => {
    const labelledBill = labelledBillOf(inputsFor(5, 2)).labelledBill;
    const input = { labelledBill, snapshot: FIXTURE_SNAPSHOT };
    const facade = createBillAnalysis({
      store: {} as never,
      vault: { ring: {} } as never,
      gateway: {} as never,
    });
    expect(await unit().checkLabelledBill(input)).toEqual(await facade.runChecksOnLabelled(input));
  });

  it("refuses an input with an unknown field or a bad labelled bill", async () => {
    const labelledBill = labelledBillOf(inputsFor(5, 0)).labelledBill;
    const extra = await unit().checkLabelledBill({
      labelledBill,
      snapshot: FIXTURE_SNAPSHOT,
      extra: 1,
    } as never);
    expect(extra).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    const bad = await unit().checkLabelledBill({
      labelledBill: { ...labelledBill, unknown: true },
      snapshot: FIXTURE_SNAPSHOT,
    });
    expect(bad).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    const version = await unit().checkLabelledBill({
      labelledBill: { ...labelledBill, schemaVersion: 99 },
      snapshot: FIXTURE_SNAPSHOT,
    });
    expect(version).toMatchObject({ ok: false, error: { code: "SCHEMA_VERSION_UNKNOWN" } });
  });
});

describe("readAccuracyPage", () => {
  it("reads a page through the gateway and returns its lines, header and totals", async () => {
    const unit = unitWith(new RecordedOutputAdapter());
    const read = await unit.readAccuracyPage(page(await fixture("skeleton-bill.pdf")));
    if (!read.ok) throw new Error(read.error.code);
    expect(read.value.state).toBe("read");
    expect(read.value).toMatchObject({ readerName: "recorded-output", readerVersion: "1" });
    expect(read.value.lines[0].cells).toEqual([
      { field: "description", text: "Room charges, general ward" },
      { field: "quantity", text: "3" },
      { field: "rate", text: "2,500.00" },
      { field: "net", text: "7,500.00" },
    ]);
    expect(read.value.headerFields.map((v) => v.field)).toContain("billNumber");
  });

  it("never returns a restricted header value and counts Indian-script lines as unread", async () => {
    const unit = unitWith(engineOf(async () => ok(reading())));
    const read = await unit.readAccuracyPage(page());
    if (!read.ok) throw new Error(read.error.code);
    expect(read.value.headerFields).toEqual([{ field: "billNumber", text: "SYN-0001" }]);
    expect(JSON.stringify(read.value)).not.toContain("CANARY-NAME-7731");
    expect(read.value.lines).toEqual([
      {
        cells: [
          { field: "code", text: "RM001" },
          { field: "net", text: "2,500.00" },
        ],
      },
    ]);
    expect(read.value.unreadLineCount).toBe(1);
    expect(read.value.totals).toEqual([{ field: "grossTotal", text: "2,510.00" }]);
  });

  it("returns a page below the legibility minimum as unreadable, with no values", async () => {
    const unit = unitWith(engineOf(async () => ok(reading({ legibility: 0.01 }))));
    const read = await unit.readAccuracyPage(page());
    expect(read).toEqual(
      ok({
        state: "unreadable",
        readerName: "recorded-output",
        readerVersion: "1",
        legibility: 0.01,
        headerFields: [],
        totals: [],
        lines: [],
        unreadLineCount: 0,
      }),
    );
  });

  it("gives READ_FAILED when the reader refuses the page", async () => {
    const unit = unitWith(new RecordedOutputAdapter());
    const read = await unit.readAccuracyPage(page(await fixture("skeleton-bill-fail.pdf")));
    expect(read).toMatchObject({ ok: false, error: { code: "READ_FAILED" } });
  });

  it("retries a crashed reader, then gives READ_FAILED", async () => {
    const engine = engineOf(async () => fail("SERVICE_UNAVAILABLE", "crash"));
    const read = await unitWith(engine).readAccuracyPage(page());
    expect(read).toMatchObject({ ok: false, error: { code: "READ_FAILED" } });
    expect(engine.readPage).toHaveBeenCalledTimes(3);
  });

  it("recovers when a retry succeeds", async () => {
    let calls = 0;
    const engine = engineOf(async () =>
      ++calls === 1 ? fail("SERVICE_UNAVAILABLE", "crash") : ok(reading()),
    );
    const read = await unitWith(engine).readAccuracyPage(page());
    expect(read.ok).toBe(true);
    expect(calls).toBe(2);
  });

  it("refuses an answer from a reader it was not wired with", async () => {
    const engine = engineOf(async () =>
      ok(reading({ readerName: "pdfjs-text", readerVersion: "6.5.438" })),
    );
    const read = await unitWith(engine).readAccuracyPage(page());
    expect(read).toMatchObject({ ok: false, error: { code: "READ_FAILED" } });
  });

  it("refuses page bytes that are not a PDF or an image, before the reader sees them", async () => {
    const engine = engineOf(async () => ok(reading()));
    const read = await unitWith(engine).readAccuracyPage(page(new Uint8Array([1, 2, 3])));
    expect(read).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    expect(engine.readPage).not.toHaveBeenCalled();
  });

  it("refuses an input with an unknown field", async () => {
    const unit = unitWith(engineOf(async () => ok(reading())));
    const read = await unit.readAccuracyPage({ ...page(), adapter: {} } as never);
    expect(read).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
  });

  it("refuses every page when no reader is wired", async () => {
    const made = createBillAnalysisAccuracy();
    if (!made.ok) throw new Error(made.error.code);
    expect(await made.value.readAccuracyPage(page())).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED" },
    });
  });

  it("refuses the real-bill tier and a reader not approved for the tier", () => {
    const engine = engineOf(async () => ok(reading()));
    expect(
      createBillAnalysisAccuracy({
        engine,
        readers: ["recorded-output"],
        tier: "production-real" as never,
      }),
    ).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    expect(
      createBillAnalysisAccuracy({ engine, readers: ["pdfjs-text"], tier: "code-tests" }),
    ).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    expect(
      createBillAnalysisAccuracy({
        engine,
        readers: ["pdfjs-text", "tesseract-js"],
        tier: "production-synthetic",
      }).ok,
    ).toBe(true);
  });
});

describe("isReaderApprovedForRealBills", () => {
  const committed = () => {
    const made = createBillAnalysisAccuracy();
    if (!made.ok) throw new Error(made.error.code);
    return made.value;
  };

  it("is false for every reader on the committed list, as residency is not decided", async () => {
    for (const [readerName, readerVersion] of [
      ["pdfjs-text", "6.5.438"],
      ["tesseract-js", "7.0.0"],
      ["recorded-output", "1"],
    ]) {
      expect(await committed().isReaderApprovedForRealBills({ readerName, readerVersion })).toEqual(
        ok({ approved: false }),
      );
    }
  });

  it("is true only for the exact version with an accuracy record after the decision", async () => {
    const list = loadApprovedReaders();
    if (!list.ok) throw new Error("list");
    const decided = {
      ...list.value,
      residencyDecidedOn: "2026-12-01",
      readers: list.value.readers.map((r) =>
        r.name === "pdfjs-text" && r.kind === "self-hosted"
          ? {
              ...r,
              tiers: [...r.tiers, "production-real" as const],
              accuracyRecords: [
                {
                  runId: "run-synthetic-1",
                  readerVersion: r.version,
                  modelChecksumSet: "a".repeat(64),
                  recordedOn: "2026-12-02",
                },
              ],
            }
          : r,
      ),
    };
    const made = createBillAnalysisAccuracy(undefined, decided);
    if (!made.ok) throw new Error(made.error.code);
    const ask = (readerName: string, readerVersion: string) =>
      made.value.isReaderApprovedForRealBills({ readerName, readerVersion });
    expect(await ask("pdfjs-text", "6.5.438")).toEqual(ok({ approved: true }));
    expect(await ask("pdfjs-text", "6.5.439")).toEqual(ok({ approved: false }));
    expect(await ask("tesseract-js", "7.0.0")).toEqual(ok({ approved: false }));
    expect(await ask("unknown-reader", "1")).toEqual(ok({ approved: false }));
  });

  it("refuses a name that is not a label", async () => {
    expect(
      await committed().isReaderApprovedForRealBills({ readerName: "a b", readerVersion: "1" }),
    ).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
  });
});

describe("checkClasses (Q8 B)", () => {
  const unit = () => {
    const made = createBillAnalysisAccuracy();
    if (!made.ok) throw new Error(made.error.code);
    return made.value;
  };

  it("gives every defined check its own class, sorted by check ID, with no guessing", async () => {
    const classes = await unit().checkClasses();
    if (!classes.ok) throw new Error(classes.error.code);
    expect(classes.value).toHaveLength(CHECK_DEFINITIONS.length);
    expect(classes.value.map((c) => c.checkId)).toEqual(
      CHECK_DEFINITIONS.map((d) => checkIdOf(d.checkId)),
    );
    for (const d of CHECK_DEFINITIONS) {
      const given = classes.value.find((c) => c.checkId === checkIdOf(d.checkId))!.checkClass;
      expect(given).toBe(
        d.suggestedClass === "likely-error" || d.suggestedClass === "worth-asking"
          ? d.suggestedClass
          : "no-class",
      );
    }
    expect(AccuracyCheckClasses.safeParse(classes.value).success).toBe(true);
  });

  it("gives the planted checks' classes and no class for per-result and Explained checks", async () => {
    const classes = await unit().checkClasses();
    if (!classes.ok) throw new Error(classes.error.code);
    const of = (id: string) => classes.value.find((c) => c.checkId === id)?.checkClass;
    for (const id of ["chk_cal-01", "chk_cal-03", "chk_cal-07", "chk_los-01", "chk_los-03"]) {
      expect(of(id)).toBe("likely-error");
    }
    expect(of("chk_dup-03")).toBe("worth-asking");
    expect(of("chk_dup-01")).toBe("no-class");
    expect(of("chk_pkg-01")).toBe("no-class");
    expect(of("chk_doc-01")).toBe("no-class");
  });

  it("maps an Explained or per-result definition to no-class", () => {
    expect(
      checkClassesOf([
        { checkId: "CAL-01", suggestedClass: "likely-error" },
        { checkId: "DUP-03", suggestedClass: "worth-asking" },
        { checkId: "DOC-01", suggestedClass: "explained" },
        { checkId: "DUP-01", suggestedClass: "per-result" },
      ]),
    ).toEqual([
      { checkId: "chk_cal-01", checkClass: "likely-error" },
      { checkId: "chk_dup-03", checkClass: "worth-asking" },
      { checkId: "chk_doc-01", checkClass: "no-class" },
      { checkId: "chk_dup-01", checkClass: "no-class" },
    ]);
  });

  it("refuses a list that breaks its strict schema", () => {
    expect(
      AccuracyCheckClasses.safeParse([{ checkId: "chk_cal-01", checkClass: "explained" }]).success,
    ).toBe(false);
    expect(
      AccuracyCheckClasses.safeParse([
        { checkId: "chk_cal-01", checkClass: "likely-error", extra: 1 },
      ]).success,
    ).toBe(false);
  });
});

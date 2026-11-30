// Step 6: the reader gateway and tiers (security-design.md sections 1, 4 and 8; NFR7.1, NFR9.1, NFR19.1).
import type { Result } from "@/contracts/types/errors";
import type { PageReading } from "@/contracts/types/shapes";
import { ADAPTER_ALLOW_LIST } from "@/contracts/server/config/runtimeConfig";
import { fail, ok } from "@/contracts/server/errors/result";
import { BILL_READER_POLICY } from "@/contracts/server/retry/policies";
import type { ApprovedReaderList } from "@/units/bill-analysis/model/approvedReader";
import {
  loadApprovedReaders,
  parseApprovedReaders,
} from "@/units/bill-analysis/reading/approvedReaders";
import { ReaderGateway, type ReaderEngine } from "@/units/bill-analysis/reading/gateway";
import { readerTierFor } from "@/units/bill-analysis/reading/tiers";

const FAST = { ...BILL_READER_POLICY, backoffMs: [1, 1, 1], jitterMs: 0 };
const PDF = new TextEncoder().encode("%PDF-1.4 synthetic");
const position = { page: 1, box: { x: 0, y: 0, w: 0.1, h: 0.1 } };
const reading = (readerName = "recorded-output", readerVersion = "1"): PageReading => ({
  readerName,
  readerVersion,
  pageNumber: 1,
  legibility: 0.9,
  headerFields: [{ field: "billNumber", text: "SYN-1", confidence: 0.9, position }],
  lineItems: [],
  totals: [],
  dischargeSummaryFields: [],
  unreadLines: [],
});
const engine = (
  answer: () => Promise<Result<unknown>>,
  name = "recorded-output",
): ReaderEngine => ({
  name,
  readPage: answer,
});
const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "OK" : r.error!.code);
const input = (pageImage: Uint8Array = PDF) => ({
  pageImage,
  pageNumber: 1,
  documentType: "final-bill",
});

function approved(): ApprovedReaderList {
  const loaded = loadApprovedReaders();
  if (!loaded.ok) throw new Error("approved list invalid");
  return structuredClone(loaded.value);
}

const paidList = (overrides: Record<string, unknown> = {}): ApprovedReaderList => {
  const parsed = parseApprovedReaders({
    schemaVersion: 1,
    residencyDecidedOn: "2026-12-01",
    readers: [
      {
        name: "example-paid",
        version: "2",
        kind: "paid",
        tiers: ["reader-test", "production-real"],
        agreementReference: "DPA-SYN",
        noTrainingTerm: "clause 4",
        zeroRetentionTerm: "clause 5",
        region: "in-south",
        accuracyRecords: [],
        ...overrides,
      },
    ],
  });
  if (!parsed.ok) throw new Error("paid list invalid");
  return parsed.value;
};

describe("approved-reader list", () => {
  it("is valid, and its reader-test entries are the contracts allow-list (CN-10)", () => {
    const list = approved();
    const readerTest = list.readers
      .filter((r) => r.tiers.includes("reader-test"))
      .map((r) => r.name);
    expect([...ADAPTER_ALLOW_LIST["reader-test"]].sort()).toEqual(readerTest.sort());
    expect(list.residencyDecidedOn).toBeNull();
  });

  it("refuses a list with an unknown field", () => {
    expect(code(parseApprovedReaders({ ...approved(), extra: true }))).toBe("VALIDATION_FAILED");
  });
});

describe("gateway start-up per tier", () => {
  const ok1 = engine(async () => ok(reading()));

  it("starts in the code-test tier with the recorded reader only", () => {
    const gw = ReaderGateway.create({
      tier: "code-tests",
      approved: approved(),
      readers: ["recorded-output"],
      engine: ok1,
    });
    expect(gw.ok && gw.value.name).toBe("recorded-output");
    const selfHosted = ReaderGateway.create({
      tier: "code-tests",
      approved: approved(),
      readers: ["tesseract-js"],
      engine: ok1,
    });
    expect(code(selfHosted)).toBe("VALIDATION_FAILED");
  });

  it("refuses an unlisted reader and a reader not approved for the tier", () => {
    expect(
      code(
        ReaderGateway.create({
          tier: "reader-test",
          approved: approved(),
          readers: ["mystery-ocr"],
          engine: ok1,
        }),
      ),
    ).toBe("VALIDATION_FAILED");
    expect(
      code(
        ReaderGateway.create({
          tier: "production-synthetic",
          approved: approved(),
          readers: ["paddleocr"],
          engine: ok1,
        }),
      ),
    ).toBe("VALIDATION_FAILED");
    expect(
      code(
        ReaderGateway.create({
          tier: "reader-test",
          approved: approved(),
          readers: [],
          engine: ok1,
        }),
      ),
    ).toBe("VALIDATION_FAILED");
  });

  it("starts the self-hosted readers in the reader-test and production-synthetic tiers", () => {
    for (const tier of ["reader-test", "production-synthetic"] as const) {
      const gw = ReaderGateway.create({
        tier,
        approved: approved(),
        readers: ["pdfjs-text", "tesseract-js"],
        engine: ok1,
      });
      expect(gw.ok && gw.value.name).toBe("pdfjs-text+tesseract-js");
    }
  });

  it("refuses a paid reader without the decided-region setting, or in another region", () => {
    const base = {
      tier: "reader-test" as const,
      approved: paidList(),
      readers: ["example-paid"],
      engine: ok1,
    };
    expect(code(ReaderGateway.create(base))).toBe("VALIDATION_FAILED");
    expect(code(ReaderGateway.create({ ...base, decidedRegion: "eu-west" }))).toBe(
      "VALIDATION_FAILED",
    );
    expect(code(ReaderGateway.create({ ...base, decidedRegion: "in-south" }))).toBe("OK");
  });

  it("refuses production-real without an accuracy record for that exact version after the residency decision", () => {
    const real = (list: ApprovedReaderList) =>
      ReaderGateway.create({
        tier: "production-real",
        approved: list,
        readers: ["example-paid"],
        engine: ok1,
        decidedRegion: "in-south",
      });
    expect(code(real(paidList()))).toBe("VALIDATION_FAILED");
    const record = { runId: "arn-1", readerVersion: "2", modelChecksumSet: "a".repeat(64) };
    expect(
      code(real(paidList({ accuracyRecords: [{ ...record, recordedOn: "2026-11-15" }] }))),
    ).toBe("VALIDATION_FAILED");
    expect(
      code(
        real(
          paidList({
            accuracyRecords: [{ ...record, readerVersion: "1", recordedOn: "2026-12-05" }],
          }),
        ),
      ),
    ).toBe("VALIDATION_FAILED");
    expect(
      code(real(paidList({ accuracyRecords: [{ ...record, recordedOn: "2026-12-05" }] }))),
    ).toBe("OK");
  });

  it("refuses production-real for every reader until residency is decided", () => {
    const list = approved();
    list.readers = list.readers.map((r) => ({
      ...r,
      tiers: [...r.tiers, "production-real"],
    })) as ApprovedReaderList["readers"];
    expect(
      code(
        ReaderGateway.create({
          tier: "production-real",
          approved: list,
          readers: ["tesseract-js"],
          engine: ok1,
        }),
      ),
    ).toBe("VALIDATION_FAILED");
  });

  it("maps build profiles to tiers and needs READER_TIER at launch", () => {
    expect(readerTierFor("test")).toEqual({ ok: true, value: "code-tests" });
    expect(readerTierFor("skeleton")).toEqual({ ok: true, value: "code-tests" });
    expect(readerTierFor("reader-test")).toEqual({ ok: true, value: "reader-test" });
    expect(code(readerTierFor("launch", {}))).toBe("VALIDATION_FAILED");
    expect(readerTierFor("launch", { READER_TIER: "production-real" })).toEqual({
      ok: true,
      value: "production-real",
    });
  });
});

describe("gateway reading", () => {
  const create = (e: ReaderEngine) => {
    const gw = ReaderGateway.create({
      tier: "code-tests",
      approved: approved(),
      readers: ["recorded-output"],
      engine: e,
      retryPolicy: FAST,
    });
    if (!gw.ok) throw new Error("gateway refused");
    return gw.value;
  };

  it("returns a strictly parsed reading", async () => {
    expect(await create(engine(async () => ok(reading()))).readPage(input())).toEqual(
      ok(reading()),
    );
  });

  it("refuses page bytes that are not a PDF or an image before they leave (NFR7.4)", async () => {
    const send = jest.fn(async () => ok(reading()));
    const gw = create(engine(send));
    expect(code(await gw.readPage(input(new TextEncoder().encode("plain text"))))).toBe(
      "VALIDATION_FAILED",
    );
    expect(code(await gw.readPage({ ...input(), extra: 1 } as never))).toBe("VALIDATION_FAILED");
    expect(send).not.toHaveBeenCalled();
    expect(gw.pageKind(PDF)).toBe("pdf");
    expect(gw.pageKind(new Uint8Array([1]))).toBeUndefined();
  });

  it("treats a malformed answer as a failed attempt and retries it", async () => {
    const send = jest.fn(async () => ok({ readerName: "recorded-output", extra: "field" }));
    expect(code(await create(engine(send)).readPage(input()))).toBe("INTERNAL");
    expect(send).toHaveBeenCalledTimes(4);
  });

  it("refuses an answer from a reader it was not wired with", async () => {
    const gw = create(engine(async () => ok(reading("tesseract-js", "7.0.0"))));
    expect(code(await gw.readPage(input()))).toBe("READ_REJECTED");
    const wrongVersion = create(engine(async () => ok(reading("recorded-output", "2"))));
    expect(code(await wrongVersion.readPage(input()))).toBe("READ_REJECTED");
  });

  it("retries a reader outage per the bill-reader policy, and passes a refusal straight back", async () => {
    const outage = jest.fn(async () => fail("SERVICE_UNAVAILABLE", "synthetic outage"));
    expect(code(await create(engine(outage)).readPage(input()))).toBe("SERVICE_UNAVAILABLE");
    expect(outage).toHaveBeenCalledTimes(4);
    const refusal = jest.fn(async () => fail("READ_REJECTED", "no recording"));
    expect(code(await create(engine(refusal)).readPage(input()))).toBe("READ_REJECTED");
    expect(refusal).toHaveBeenCalledTimes(1);
  });

  it("refuses an answer with more rows than a page may hold", async () => {
    const big = {
      ...reading(),
      lineItems: Array.from({ length: 2001 }, () => ({ cells: [], position })),
    };
    expect(code(await create(engine(async () => ok(big))).readPage(input()))).toBe("INTERNAL");
  });
});

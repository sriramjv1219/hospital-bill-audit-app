// Builds synthetic sessions for the bill-model tests: page readings stored the way readPage stores
// them (restricted values sealed), then the bill model built, confirmed and corrected. Every bill,
// name and number here is invented for software tests; no real or redacted bill is ever used.
import type { FileId, PageId, SessionId } from "@/contracts/types/ids";
import type { BuildBillModelInput } from "@/contracts/types/interfaces/units";
import type { BillStage, PageReading, RuleSnapshot } from "@/contracts/types/shapes";
import { newId } from "@/contracts/server/ids/newId";
import { FIXTURE_SNAPSHOT } from "@/units/bill-analysis/fixtures/snapshot";
import { buildBillModel } from "@/units/bill-analysis/builder/buildBillModel";
import { CatalogueCache } from "@/units/bill-analysis/builder/catalogueCache";
import { applyCaseConfirmation } from "@/units/bill-analysis/corrections/applyCaseConfirmation";
import { applyLineCorrection } from "@/units/bill-analysis/corrections/applyLineCorrection";
import type { BillModel } from "@/units/bill-analysis/model/billModel";
import { isRestrictedField, type ExtractionRecord } from "@/units/bill-analysis/model/reading";
import { pageFingerprint } from "@/units/bill-analysis/parse/fingerprint";
import { readPage } from "@/units/bill-analysis/reading/readPage";
import { BillModelRepository } from "@/units/bill-analysis/store/billModelRepository";
import { testParts, type TestParts } from "../deps";
import { pageBytes } from "../helpers";

/** A value: its text, or its text and the reader's confidence. */
export type V = string | [text: string, confidence: number];

/** One synthetic page, as the reader would report it. */
export interface PageSpec {
  readonly documentType: string;
  readonly fileId?: FileId;
  readonly pageNumber?: number;
  readonly pageOfPage?: { current: number; total: number };
  readonly header?: Record<string, V>;
  readonly lines?: Record<string, V>[];
  readonly totals?: Record<string, V>;
  readonly summary?: Record<string, V>;
  readonly unread?: { amountText?: string; reason?: "illegible" | "reader-reported" }[];
  readonly readAt?: string;
  /** Confidence of values given as plain text (default 0.95). */
  readonly confidence?: number;
}

const at = (row: number, x = 0.1, w = 0.3) => ({
  page: 1,
  box: { x, y: Math.round((0.05 + row * 0.02) * 10_000) / 10_000, w, h: 0.015 },
});

export interface StoredPage {
  readonly fileId: FileId;
  readonly pageId: PageId;
  readonly record: ExtractionRecord;
}

let clockSeconds = 0;
/** A distinct, increasing read time for each page (file intake order follows it). */
function nextReadAt(): string {
  clockSeconds += 1;
  return new Date(Date.UTC(2026, 10, 30, 9, 0, clockSeconds))
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z");
}

/** A fixed clock for the model's `builtAt` and the corrections' times. */
export const FIXED_NOW = () => new Date("2026-11-30T12:00:00Z");

/** One synthetic session with its own store, key ring, repository and catalogue cache. */
export class Scenario {
  readonly sessionId: SessionId = newId("SessionId");
  readonly repository: BillModelRepository;
  readonly catalogues = new CatalogueCache();
  now: () => Date = FIXED_NOW;

  private constructor(readonly parts: TestParts) {
    this.repository = new BillModelRepository(parts.store);
  }

  static async create(): Promise<Scenario> {
    return new Scenario(await testParts());
  }

  /** Stores a synthetic page reading; restricted header values are sealed as readPage does. */
  async page(spec: PageSpec): Promise<StoredPage> {
    const conf = spec.confidence ?? 0.95;
    let row = 0;
    const value = (field: string, v: V, x = 0.1) => {
      const [text, confidence] = typeof v === "string" ? [v, conf] : v;
      return { field, text, confidence, position: at(row, x) };
    };
    const headerFields = Object.entries(spec.header ?? {}).map(([f, v]) => {
      const r = value(f, v);
      row += 1;
      return r;
    });
    const lineItems = (spec.lines ?? []).map((cells) => {
      const line = {
        cells: Object.entries(cells).map(([f, v], i) => value(f, v, 0.05 + i * 0.12)),
        position: at(row, 0.05, 0.9),
      };
      row += 1;
      return line;
    });
    const totals = Object.entries(spec.totals ?? {}).map(([f, v]) => {
      const r = value(f, v, 0.6);
      row += 1;
      return r;
    });
    const summary = Object.entries(spec.summary ?? {}).map(([f, v]) => {
      const r = value(f, v);
      row += 1;
      return r;
    });
    const unreadLines = (spec.unread ?? []).map((u) => {
      const r = {
        position: at(row, 0.05, 0.9),
        reason: u.reason ?? ("illegible" as const),
        ...(u.amountText !== undefined ? { amountText: u.amountText } : {}),
      };
      row += 1;
      return r;
    });
    const reading: PageReading = {
      readerName: "recorded-output",
      readerVersion: "1",
      pageNumber: spec.pageNumber ?? 1,
      legibility: 0.95,
      headerFields,
      lineItems,
      totals,
      dischargeSummaryFields: summary,
      unreadLines: [],
    };
    const sealed: ExtractionRecord["headerFields"] = [];
    for (const h of headerFields) {
      if (!isRestrictedField(h.field)) {
        sealed.push(h);
        continue;
      }
      const s = await this.parts.vault.seal(this.sessionId, h.field, h.text);
      if (!s.ok) throw new Error("could not seal");
      sealed.push({
        field: h.field,
        sealed: s.value,
        confidence: h.confidence,
        position: h.position,
      });
    }
    const fileId = spec.fileId ?? newId("FileId");
    const pageId = newId("PageId");
    const record: ExtractionRecord = {
      schemaVersion: 1,
      extractionId: newId("ExtractionId"),
      sessionId: this.sessionId,
      fileId,
      pageId,
      pageNumber: spec.pageNumber ?? 1,
      documentType: spec.documentType,
      state: "read",
      readerName: "recorded-output",
      readerVersion: "1",
      legibility: 0.95,
      ...(spec.pageOfPage ? { pageOfPage: spec.pageOfPage } : {}),
      pageFingerprint: pageFingerprint(reading),
      headerFields: sealed,
      lineRows: lineItems,
      totals,
      dischargeSummaryFields: summary,
      unreadLines,
      readAt: spec.readAt ?? nextReadAt(),
    };
    const put = await this.parts.store.putPageReading(record);
    if (!put.ok) throw new Error(put.error.reason);
    return { fileId, pageId, record };
  }

  /** Reads a generated synthetic fixture page through readPage and the recorded-output adapter. */
  async readFixture(
    id: string,
    documentType: string,
    fileId: FileId = newId("FileId"),
    pageNumber = 1,
  ) {
    const result = await readPage(
      { ...this.parts, now: () => new Date(Date.UTC(2026, 10, 30, 8, 0, (clockSeconds += 1))) },
      {
        sessionId: this.sessionId,
        fileId,
        pageId: newId("PageId"),
        pageNumber,
        pageImage: await pageBytes(id),
        documentType,
        adapter: this.parts.gateway,
      },
    );
    if (!result.ok) throw new Error(`fixture ${id} did not read: ${result.error.code}`);
    return { fileId, result: result.value };
  }

  private deps() {
    return {
      store: this.parts.store,
      repository: this.repository,
      ring: this.parts.ring,
      catalogues: this.catalogues,
      now: this.now,
    };
  }

  build(
    billStage?: BillStage,
    snapshot: RuleSnapshot = FIXTURE_SNAPSHOT,
    documents?: BuildBillModelInput["documents"],
  ) {
    return buildBillModel(this.deps(), {
      sessionId: this.sessionId,
      snapshot,
      ...(billStage ? { billStage } : {}),
      ...(documents ? { documents } : {}),
    });
  }

  /** Builds with document-intake's `documents` list (CN-DI1) and returns the stored model. */
  async builtWith(
    documents: NonNullable<BuildBillModelInput["documents"]>,
    billStage?: BillStage,
  ): Promise<BillModel> {
    const result = await this.build(billStage, FIXTURE_SNAPSHOT, documents);
    if (!result.ok) throw new Error(`build failed: ${result.error.code} ${result.error.reason}`);
    return this.model();
  }

  /** Builds and returns the stored model, failing the test if the build fails. */
  async built(billStage?: BillStage, snapshot?: RuleSnapshot): Promise<BillModel> {
    const result = await this.build(billStage, snapshot);
    if (!result.ok) throw new Error(`build failed: ${result.error.code} ${result.error.reason}`);
    return this.model();
  }

  async model(): Promise<BillModel> {
    const m = await this.repository.load(this.sessionId);
    if (!m.ok) throw new Error(`no model: ${m.error.code}`);
    return m.value;
  }

  confirmCase(fields: Record<string, string>) {
    return applyCaseConfirmation(this.deps(), { sessionId: this.sessionId, fields } as never);
  }

  correct(lineId: string, field: string, newValue: string) {
    return applyLineCorrection(this.deps(), {
      sessionId: this.sessionId,
      lineId,
      field,
      newValue,
    } as never);
  }
}

/** The line of a model with the given original description. */
export function lineNamed(model: BillModel, description: string) {
  const line = model.lines.find((l) => l.originalDescription === description);
  if (!line) throw new Error(`no line ${description}`);
  return line;
}

/** A final-bill header for the synthetic hospital. */
export const HOSPITAL_HEADER = {
  hospitalName: "Sample Care Hospital (synthetic)",
  hospitalCity: "Bengaluru",
} as const;

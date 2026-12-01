import "server-only";
import type { Result } from "@/contracts/types/errors";
import type { BillReaderAdapter, ReadPageAdapterInput } from "@/contracts/types/interfaces/c6";
import type { PageReading } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import { BILL_READER_POLICY, type RetryPolicy } from "@/contracts/server/retry/policies";
import { withRetry } from "@/contracts/server/retry/withRetry";
import { ReadPageAdapterInput as ReadPageAdapterInputSchema } from "@/contracts/server/schemas/operations";
import { parseInput } from "@/contracts/server/schemas/parse";
import { PageReading as PageReadingSchema } from "@/contracts/server/schemas/shapes";
import type {
  ApprovedReaderEntry,
  ApprovedReaderList,
  ReaderTier,
} from "@/units/bill-analysis/model/approvedReader";
import { findReader } from "@/units/bill-analysis/reading/approvedReaders";
import { checkPageBytes, type PageKind } from "@/units/bill-analysis/reading/pageChecks";

/**
 * What the gateway hands page bytes to: the reader pool (self-hosted readers in their own
 * processes) or the recorded-output adapter of the code tests. Its answer is checked by the
 * gateway, never trusted.
 */
export interface ReaderEngine {
  readonly name: string;
  readPage(input: ReadPageAdapterInput): Promise<Result<unknown>>;
  /** True when a reader process is free now; engines without processes are always free. */
  hasIdle?(): boolean;
  /** Reads only on a free process, never queueing (the probe, NFR3.2). */
  readOnIdle?(input: ReadPageAdapterInput): Promise<Result<unknown>>;
}

/** What the gateway is built with (security-design.md section 1). */
export interface GatewayConfig {
  readonly tier: ReaderTier;
  readonly approved: ApprovedReaderList;
  /** The readers the engine runs, by approved-list name (for example pdfjs-text and tesseract-js). */
  readonly readers: readonly string[];
  readonly engine: ReaderEngine;
  /** The founder's decided processing region (`DECIDED_REGION`), once residency is decided. */
  readonly decidedRegion?: string;
  /** The adapter's time limit and retries (contracts BR9.2); tests shorten the waits. */
  readonly retryPolicy?: RetryPolicy;
}

function refusal(
  entry: ApprovedReaderEntry | undefined,
  config: GatewayConfig,
): string | undefined {
  const { tier } = config;
  if (!entry) return "a wired reader is not on the approved-reader list";
  if (!entry.tiers.includes(tier)) return "a wired reader is not approved for this tier";
  if (tier === "code-tests" && entry.kind !== "recorded") {
    return "the code-test tier wires only the recorded-output adapter (NFR19.1)";
  }
  if (entry.kind === "paid") {
    if (!config.decidedRegion) return "a paid reader needs the decided-region setting (NFR9.1)";
    if (config.decidedRegion !== entry.region)
      return "a paid reader's region does not match the decided region";
  }
  if (tier === "production-real") {
    const decided = config.approved.residencyDecidedOn;
    if (!decided) return "real bills wait for the data-residency decision (NFR9.1)";
    if (entry.kind === "recorded") return "the recorded reader never reads real bills";
    const accurate = entry.accuracyRecords.some(
      (run) => run.readerVersion === entry.version && run.recordedOn > decided,
    );
    if (!accurate)
      return "real bills need an accuracy record for this exact reader version (NFR4.1)";
  }
  return undefined;
}

/**
 * The reader gateway (security-design.md sections 1 and 4; NFR7.1, NFR7.4, NFR19.1): the only
 * code that hands page bytes onward. It implements the C3 adapter: it checks every page's size
 * and kind before sending it, applies the bill-reader time limit and retries, parses every
 * answer strictly and refuses an answer from a reader it was not wired with.
 */
export class ReaderGateway implements BillReaderAdapter {
  readonly name: string;
  readonly schemaVersion = 1 as const;
  private readonly versions: ReadonlyMap<string, string>;

  private constructor(private readonly config: GatewayConfig) {
    this.name = config.readers.join("+");
    this.versions = new Map(
      config.readers.map((name) => [name, findReader(config.approved, name)?.version ?? ""]),
    );
  }

  /** Builds the gateway, or explains why it refuses to start. */
  static create(config: GatewayConfig): Result<ReaderGateway> {
    if (config.readers.length === 0) return fail("VALIDATION_FAILED", "no reader is wired");
    for (const name of config.readers) {
      const reason = refusal(findReader(config.approved, name), config);
      if (reason) return fail("VALIDATION_FAILED", reason);
    }
    return ok(new ReaderGateway(config));
  }

  /** The tier the gateway was started for. */
  get tier(): ReaderTier {
    return this.config.tier;
  }

  readPage(input: ReadPageAdapterInput): Promise<Result<PageReading>> {
    const checked = parseInput(ReadPageAdapterInputSchema, input);
    if (!checked.ok) return Promise.resolve(checked);
    const kind = checkPageBytes(checked.value.pageImage);
    if (!kind.ok) return Promise.resolve(kind);
    return withRetry(this.config.retryPolicy ?? BILL_READER_POLICY, () =>
      this.attempt(checked.value),
    );
  }

  /** True when a reader process is free now, so the probe never queues behind real pages. */
  hasIdleReader(): boolean {
    return this.config.engine.hasIdle?.() ?? true;
  }

  /**
   * One attempt on a free reader, with no retries (the probe, NFR3.2): the same page checks and
   * answer checks as `readPage`.
   */
  async readOnIdle(input: ReadPageAdapterInput): Promise<Result<PageReading>> {
    const checked = parseInput(ReadPageAdapterInputSchema, input);
    if (!checked.ok) return checked;
    const kind = checkPageBytes(checked.value.pageImage);
    if (!kind.ok) return kind;
    const engine = this.config.engine;
    return this.attempt(checked.value, (i) =>
      engine.readOnIdle ? engine.readOnIdle(i) : engine.readPage(i),
    );
  }

  /** Which kind of page the bytes are (`pdf` or `image`), for the page event (NFR18.1). */
  pageKind(pageImage: Uint8Array): PageKind | undefined {
    const kind = checkPageBytes(pageImage);
    return kind.ok ? kind.value : undefined;
  }

  private async attempt(
    input: ReadPageAdapterInput,
    send: (input: ReadPageAdapterInput) => Promise<Result<unknown>> = (i) =>
      this.config.engine.readPage(i),
  ): Promise<Result<PageReading>> {
    const answer = await send(input);
    if (!answer.ok) return answer;
    // A malformed or oversized answer is a failed attempt (NFR7.4).
    const reading = PageReadingSchema.safeParse(answer.value);
    if (!reading.success) return fail("INTERNAL", "reader answer did not match its schema");
    const expected = this.versions.get(reading.data.readerName);
    if (expected === undefined || expected !== reading.data.readerVersion) {
      return fail("READ_REJECTED", "answer came from a reader the gateway was not wired with");
    }
    return ok(reading.data);
  }
}

import "@/units/findings-report/boundary";
import type { Failure, Result } from "@/contracts/types/errors";
import type { CheckRunId, FindingId, ReportId, SessionId } from "@/contracts/types/ids";
import type {
  CheckOutcome,
  ReportBillDetailsInput,
  RuleSnapshot,
  RunPurpose,
} from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { log } from "@/contracts/server/log/logger";
import {
  buildFindingsFrom,
  validateBuildInput,
} from "@/units/findings-report/build/findingBuilder";
import { outcomesDigest } from "@/units/findings-report/ids/outcomesDigest";
import {
  STORED_SCHEMA_VERSION,
  type ReportHead,
  type RevisionHeader,
} from "@/units/findings-report/model/stored";
import {
  BUILD_DEADLINE_MS,
  Deadline,
  systemClock,
  type Clock,
} from "@/units/findings-report/publish/deadline";
import { builtOf, planChunks, revisionFrom } from "@/units/findings-report/publish/revisionData";
import { buildLadder, type Timeline } from "@/units/findings-report/report/ladder";
import { buildFirstLook, buildReportHead } from "@/units/findings-report/report/reportBuilder";
import type { ReportStore } from "@/units/findings-report/store/reportStore";
import { CONTENT_VERSION } from "@/units/findings-report/wording/contentVersion";

/*
 * The RevisionPublisher (W1, W2; security-design section 10 and its refinements 1 to 5; R-01,
 * R-02, R-10, R-11). `buildFindings` opens the next revision by compare-and-set, sweeps left-over
 * revisions below it, builds and writes the revision (chunks first, then the header), and returns
 * the revision number. `buildReport` completes exactly that revision: it adds the ladder from the
 * grievance timelines and publishes it in one conditional step, with the first look for a
 * first-look run. Every exit other than a successful publish deletes the build's own revision,
 * best effort. Every store call keeps to the 50 s deadline.
 */

/** Reads the grievance timelines for a rule version (C13 through the rules-access facade). */
export type TimelinesReader = (
  ruleLibraryVersion: string,
  timeLimitMs: number,
) => Promise<Result<readonly Timeline[]>>;

/** What the publisher needs. */
export interface PublisherDeps {
  readonly store: ReportStore;
  readonly timelines: TimelinesReader;
  readonly clock?: Clock;
}

/** The `buildFindings` input (C11, R-10). */
export interface BuildFindingsRequest {
  readonly sessionId: SessionId;
  readonly run: {
    readonly checkRunId: CheckRunId;
    readonly purpose: RunPurpose;
    readonly ruleLibraryVersion: string;
  };
  readonly outcomes: readonly CheckOutcome[];
  readonly snapshot: RuleSnapshot;
  readonly billDetails: ReportBillDetailsInput;
}

/** The `buildReport` input (C11, R-10). */
export interface BuildReportRequest {
  readonly sessionId: SessionId;
  readonly checkRunId: CheckRunId;
  readonly revision: number;
  readonly snapshot: RuleSnapshot;
}

const iso = (ms: number) => new Date(ms).toISOString();

/** The revision publisher. */
export class RevisionPublisher {
  private readonly clock: Clock;

  constructor(private readonly deps: PublisherDeps) {
    this.clock = deps.clock ?? systemClock;
  }

  /** W1: opens, builds and writes a revision; returns its finding IDs and number (R-10). */
  async buildFindings(
    input: BuildFindingsRequest,
  ): Promise<Result<{ findingIds: FindingId[]; revision: number }>> {
    const started = this.clock.now();
    const deadline = new Deadline(this.clock, started + BUILD_DEADLINE_MS);
    const counts = { lineCount: input.billDetails.lines.length, findingCount: 0, withheldCount: 0 };
    // W1 step 1: a bad input is refused before the store is touched (BR1.4).
    const valid = validateBuildInput({ ...input, details: input.billDetails });
    if (!valid.ok) return this.failed(valid, started, counts);
    const opened = await this.open(input.sessionId, deadline);
    if (!opened.ok) return this.failed(opened, started, counts);
    const { revision, reportId } = opened.value;
    const result = await this.writeRevision(input, revision, reportId, started, deadline, counts);
    if (!result.ok) {
      await this.cleanUp(input.sessionId, revision, deadline);
      return this.failed(result, started, counts);
    }
    return ok({ findingIds: result.value, revision });
  }

  /** W2: completes and publishes exactly the revision named (R-10). */
  async buildReport(
    input: BuildReportRequest,
  ): Promise<Result<{ reportId: ReportId; revision: number }>> {
    const started = this.clock.now();
    const { sessionId, revision } = input;
    // The header holds the build deadline; until it is read, allow one build's time.
    const early = new Deadline(this.clock, started + BUILD_DEADLINE_MS);
    const header = await early.call(() => this.deps.store.readHeader(sessionId, revision));
    const counts = { lineCount: 0, findingCount: 0, withheldCount: 0 };
    if (!header.ok) {
      const code = header.error.code;
      // Review R-04 (a): an exit other than a publish deletes its own revision, best effort, even
      // when the header cannot be read. A missing revision has nothing to delete, and a closed
      // session is cleared by its deletion. `deleteRevision` never deletes the current revision.
      if (code !== "NOT_FOUND" && code !== "SESSION_INVALID") {
        await this.cleanUp(sessionId, revision, early);
      }
      const refused =
        code === "NOT_FOUND" ? fail("VALIDATION_FAILED", "no such building revision") : header;
      return this.failed(refused, started, counts);
    }
    const h = header.value;
    Object.assign(counts, {
      lineCount: h.lineCount,
      findingCount: h.findingCount,
      withheldCount: h.withheldCount,
    });
    const buildStart = Date.parse(h.startedAt);
    // Never another check run's revision, nor a finished one; and never "the building one".
    if (h.state !== "building" || h.checkRunId !== input.checkRunId) {
      return this.failed(
        fail("VALIDATION_FAILED", "not this run's building revision"),
        buildStart,
        counts,
      );
    }
    const deadline = new Deadline(this.clock, Date.parse(h.deadlineAt));
    const done = await this.completeAndPublish(input, h, deadline);
    if (!done.ok) {
      await this.cleanUp(sessionId, revision, deadline);
      return this.failed(done, buildStart, counts);
    }
    // Refinement 2: just after the switch, delete only the revisions below this one.
    const below = await deadline.call(() =>
      this.deps.store.deleteRevisionsBelow(sessionId, revision),
    );
    if (!below.ok) log("store.call.failed", { step: "report", revision, code: below.error.code });
    log("report-build-completed", { durationMs: this.clock.now() - buildStart, ...counts });
    return ok({ reportId: h.reportId, revision });
  }

  // ---------- W1 steps ----------

  /** Opens the next revision by compare-and-set, retried while the deadline allows (R-01). */
  private async open(
    sessionId: SessionId,
    deadline: Deadline,
  ): Promise<Result<{ revision: number; reportId: ReportId }>> {
    while (!deadline.passed()) {
      const pointer = await deadline.call(() => this.deps.store.readPointer(sessionId));
      if (!pointer.ok) return pointer;
      const latest = pointer.value?.latestStarted ?? 0;
      const reportId = pointer.value?.reportId ?? newId("ReportId");
      const opened = await deadline.call(() =>
        this.deps.store.openRevision(sessionId, latest, reportId),
      );
      if (opened.ok) {
        // Refinement 5 (R-11): sweep every revision below this one except the current one.
        const swept = await deadline.call(() =>
          this.deps.store.sweepAtOpen(sessionId, opened.value.revision),
        );
        if (!swept.ok && swept.error.code === "SESSION_INVALID") return swept;
        // Review R-04 (b): any other sweep failure does not stop the build (the next open sweeps
        // again), but it is logged with codes only, so the "builds failing" alert can see it.
        if (!swept.ok) {
          log("store.call.failed", {
            step: "report",
            revision: opened.value.revision,
            code: swept.error.code,
          });
        }
        return ok({ revision: opened.value.revision, reportId: opened.value.reportId });
      }
      // Another build moved the pointer: read it again and retry.
      if (opened.error.code !== "VALIDATION_FAILED") return opened;
    }
    return fail("STORE_UNAVAILABLE", "the build deadline has passed");
  }

  /** Builds the findings and writes the revision: chunks first, then the header. */
  private async writeRevision(
    input: BuildFindingsRequest,
    revision: number,
    reportId: ReportId,
    started: number,
    deadline: Deadline,
    counts: { lineCount: number; findingCount: number; withheldCount: number },
  ): Promise<Result<FindingId[]>> {
    const built = await buildFindingsFrom({
      sessionId: input.sessionId,
      reportId,
      revision,
      run: input.run,
      outcomes: input.outcomes,
      snapshot: input.snapshot,
      details: input.billDetails,
    });
    if (!built.ok) return built;
    counts.findingCount = built.value.findings.length;
    counts.withheldCount = built.value.withheld.length;
    // The ladder is added by buildReport from the grievance timelines (W2 step 2).
    const head = buildReportHead(built.value, {
      purpose: input.run.purpose,
      snapshot: input.snapshot,
      timelines: undefined,
      generatedAt: iso(started),
    });
    if (!head.ok) return head;
    const planned = planChunks(input.sessionId, revision, built.value, input.billDetails, {
      ...head.value,
      ladder: [],
    });
    if (!planned.ok) return planned;
    for (const p of planned.value) {
      const written = await deadline.call(() =>
        this.deps.store.writeChunk(input.sessionId, revision, p.part, p.index, p.chunk),
      );
      if (!written.ok) return written;
    }
    const header: RevisionHeader = {
      schemaVersion: STORED_SCHEMA_VERSION,
      revision,
      reportId,
      state: "building",
      checkRunId: input.run.checkRunId,
      purpose: input.run.purpose,
      startedAt: iso(started),
      deadlineAt: iso(deadline.at),
      ruleLibraryVersion: input.snapshot.ruleLibraryVersion,
      referenceDataVersions: { ...input.snapshot.referenceDataVersions },
      contentVersion: CONTENT_VERSION,
      outcomesDigest: await outcomesDigest({
        outcomes: input.outcomes,
        billDetails: input.billDetails,
      }),
      chunks: planned.value.map((p) => ({
        part: p.part,
        index: p.index,
        items: (p.chunk.items as readonly unknown[]).length,
      })),
      ...counts,
    };
    if (deadline.passed()) return fail("INTERNAL", "the build deadline has passed");
    const written = await deadline.call(() => this.deps.store.writeHeader(input.sessionId, header));
    if (!written.ok) return written;
    return ok(built.value.findings.map((f) => f.findingId));
  }

  // ---------- W2 steps ----------

  /** Adds the ladder, then publishes in one conditional step (refinements 1 and 3). */
  private async completeAndPublish(
    input: BuildReportRequest,
    header: RevisionHeader,
    deadline: Deadline,
  ): Promise<Result<void>> {
    const { sessionId, revision } = input;
    if (deadline.passed()) return fail("INTERNAL", "the build deadline has passed");
    if (input.snapshot.ruleLibraryVersion !== header.ruleLibraryVersion) {
      return fail("VALIDATION_FAILED", "the snapshot is not the revision's rule version");
    }
    const timelines = await deadline.call(() =>
      this.deps.timelines(header.ruleLibraryVersion, Math.min(5_000, deadline.left())),
    );
    if (!timelines.ok) {
      return timelines.error.code === "SESSION_INVALID"
        ? timelines
        : fail("STORE_UNAVAILABLE", "the grievance timelines could not be read");
    }
    const chunks = await deadline.call(() => this.deps.store.readChunks(sessionId, header));
    if (!chunks.ok)
      return chunks.error.code === "NOT_FOUND" ? fail("VALIDATION_FAILED", "overtaken") : chunks;
    const data = revisionFrom(chunks.value);
    if (!data.ok) return data;
    const head: ReportHead = { ...data.value.head, ladder: buildLadder(timelines.value) };
    const ref = header.chunks.find((c) => c.part === "report-head")!;
    const written = await deadline.call(() =>
      this.deps.store.writeChunk(sessionId, revision, "report-head", ref.index, {
        schemaVersion: STORED_SCHEMA_VERSION,
        part: "report-head",
        items: [head],
      }),
    );
    if (!written.ok) return this.refused(written, revision);
    const firstLook =
      header.purpose === "first-look"
        ? buildFirstLook(builtOf(data.value), header.checkRunId, revision, iso(this.clock.now()))
        : undefined;
    if (deadline.passed()) return fail("INTERNAL", "the build deadline has passed");
    const published = await deadline.call(() =>
      this.deps.store.publish(sessionId, revision, firstLook),
    );
    if (!published.ok) return this.refused(published, revision);
    return published;
  }

  /** A refused write or publish: logged with the revision number only (refinement 3). */
  private refused(result: Failure, revision: number): Failure {
    const code = result.error.code;
    if (code === "VALIDATION_FAILED" || code === "SESSION_INVALID") {
      log("report-publish-refused", { revision });
    }
    return result;
  }

  // ---------- every exit ----------

  /** Deletes the build's own revision, best effort (R-02); never the current one. */
  private async cleanUp(sessionId: SessionId, revision: number, deadline: Deadline): Promise<void> {
    const limit = new Deadline(this.clock, Math.max(deadline.at, this.clock.now() + 5_000));
    const deleted = await limit.call(() => this.deps.store.deleteRevision(sessionId, revision));
    if (!deleted.ok)
      log("store.call.failed", { step: "report", revision, code: deleted.error.code });
  }

  private failed(
    result: Failure,
    started: number,
    counts: { lineCount: number; findingCount: number; withheldCount: number },
  ): Failure {
    log("report-build-failed", {
      durationMs: Math.max(0, this.clock.now() - started),
      code: result.error.code,
      ...counts,
    });
    return result;
  }
}

import "server-only";
import { readFileSync } from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Result } from "@/contracts/types/errors";
import type { PageReading } from "@/contracts/types/shapes";
import { fail, ok } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import { PageReading as PageReadingSchema } from "@/contracts/server/schemas/shapes";
import type { ReaderGateway } from "@/units/bill-analysis/reading/gateway";
import { createHash } from "node:crypto";

/** A probe answer must arrive within these limits (NFR Requirements R-12): 22 s for the PDF page, 45 s for the photo. */
export const PROBE_LIMIT_MS = { pdf: 22_000, photo: 45_000 } as const;
/** A paid reader is probed at most every 15 minutes, to limit cost (security-design.md section 11). */
export const PAID_PROBE_EVERY_MINUTES = 15;
const MINUTE_MS = 60_000;

/** One synthetic probe page with the reading it must give exactly. */
export interface ProbePage {
  readonly kind: keyof typeof PROBE_LIMIT_MS;
  readonly bytes: Uint8Array;
  readonly recording: PageReading;
}

/** How one minute counted. `skipped`: a paid reader's minute between probes, not counted. */
export type MinuteStatus = "up" | "down" | "left-out" | "skipped";

/** What the probe is built with. */
export interface ProbeDeps {
  readonly gateway: Pick<ReaderGateway, "hasIdleReader" | "readOnIdle">;
  /** The PDF page first, then the photo page; the probe alternates between them. */
  readonly pages: readonly [ProbePage, ProbePage];
  /** True for a paid reader. */
  readonly paid?: boolean;
  readonly now?: () => number;
  readonly labels?: { readonly readerName: string; readonly readerVersion: string };
}

/**
 * The reader probe (security-design.md section 11; NFR3.2; NFR Requirements R-12; NFR Design
 * R-11). Each minute counts as up when a real page was read successfully in it. Otherwise an
 * idle reader reads the next probe page, alternating the PDF and the photo page, so both paths
 * are watched and the probe never queues behind real pages; it succeeds when the answer arrives
 * within its limit and matches the page's recording exactly. A minute with no real success and
 * no idle reader is left out of the count. A paid reader is probed at most every 15 minutes.
 */
export class ReaderProbe {
  private lastRealSuccess = Number.NEGATIVE_INFINITY;
  private nextPage = 0;
  private minutesSinceProbe = Number.POSITIVE_INFINITY;
  private timer: ReturnType<typeof setInterval> | undefined;
  private readonly now: () => number;

  constructor(private readonly deps: ProbeDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** Records a real page read successfully now. */
  noteRealSuccess(): void {
    this.lastRealSuccess = this.now();
  }

  /** Decides the minute that ends now. */
  async tick(): Promise<MinuteStatus> {
    const now = this.now();
    if (now - this.lastRealSuccess < MINUTE_MS) {
      this.emit("reader.probe.ok");
      return "up";
    }
    this.minutesSinceProbe += 1;
    if (this.deps.paid && this.minutesSinceProbe < PAID_PROBE_EVERY_MINUTES) return "skipped";
    if (!this.deps.gateway.hasIdleReader()) {
      this.emit("reader.probe.left-out");
      return "left-out";
    }
    this.minutesSinceProbe = 0;
    const page = this.deps.pages[this.nextPage];
    this.nextPage = (this.nextPage + 1) % this.deps.pages.length;
    const startedAt = this.now();
    const read = await this.within(PROBE_LIMIT_MS[page.kind], () =>
      this.deps.gateway.readOnIdle({
        pageImage: page.bytes,
        pageNumber: 1,
        documentType: "final-bill",
      }),
    );
    const durationMs = this.now() - startedAt;
    const up =
      read.ok &&
      durationMs <= PROBE_LIMIT_MS[page.kind] &&
      isDeepStrictEqual({ ...read.value, pageNumber: 1 }, { ...page.recording, pageNumber: 1 });
    this.emit(up ? "reader.probe.ok" : "reader.probe.failed", durationMs);
    return up ? "up" : "down";
  }

  /** Runs `tick` once a minute; the timer never keeps the process alive. */
  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick(), MINUTE_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }

  private emit(
    event: "reader.probe.ok" | "reader.probe.failed" | "reader.probe.left-out",
    durationMs?: number,
  ): void {
    log(event, { ...(durationMs !== undefined ? { durationMs } : {}), ...this.deps.labels });
  }

  private within<T>(limitMs: number, run: () => Promise<Result<T>>): Promise<Result<T>> {
    return new Promise((resolve) => {
      const timer = setTimeout(
        () => resolve(fail("READ_TIMEOUT", "probe answer was late")),
        limitMs,
      );
      timer.unref?.();
      run().then(
        (result) => {
          clearTimeout(timer);
          resolve(result);
        },
        () => {
          clearTimeout(timer);
          resolve(fail("INTERNAL", "probe read faulted"));
        },
      );
    });
  }
}

/**
 * How a minute counts with several workers (NFR Design R-11): up when any worker was up, left out
 * when every worker left it out, skipped when every worker skipped it, and down otherwise.
 */
export function combineWorkers(statuses: readonly MinuteStatus[]): MinuteStatus {
  if (statuses.includes("up")) return "up";
  const counted = statuses.filter((s) => s !== "skipped");
  if (counted.length === 0) return "skipped";
  return counted.every((s) => s === "left-out") ? "left-out" : "down";
}

/** The committed probe pages and their recordings (`probe/pages`, generated with the fixtures). */
export function loadProbePages(root: string = process.cwd()): Result<[ProbePage, ProbePage]> {
  try {
    const dir = path.join(root, "units/bill-analysis/probe");
    const doc = JSON.parse(readFileSync(path.join(dir, "probe-recordings.json"), "utf8")) as {
      recordings: Record<string, { id: string; reading: unknown }>;
    };
    const page = (kind: ProbePage["kind"], file: string): ProbePage => {
      const bytes = new Uint8Array(readFileSync(path.join(dir, "pages", file)));
      const sha = createHash("sha256").update(bytes).digest("hex");
      const recording = PageReadingSchema.parse(doc.recordings[sha]?.reading);
      return { kind, bytes, recording };
    };
    return ok([page("pdf", "probe-pdf.pdf"), page("photo", "probe-photo.png")]);
  } catch {
    return fail("NOT_FOUND", "probe pages or their recordings are missing");
  }
}

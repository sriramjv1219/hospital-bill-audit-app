// Sharing a worker's six readers between its reading jobs (NFR1.6 as replaced; performance-design
// section 3; Infrastructure Design R-16; review R-11; D-CD15; code-generation Step 22).
//
// - Reading jobs are ordered by when their read step opened. A free reader takes the next unread
//   page of the earliest job that has one, so a later job only gets readers the earlier ones cannot
//   use, and the earliest job is never slowed by a later one.
// - No job has more than six pages in flight.
// - A reader is free only when its call settles, including a call whose answer was dropped at the
//   end of a budget: such a call holds its reader until it returns (R-16).
// - A job's read budget starts when it is the earliest reading job and can have every reader it
//   needs: six, or its unread pages if fewer. Pages read before then on spare readers are a head
//   start. The budget start is kept in memory; a resumed read step opens a new reading.
// It calls nothing itself: each page's work is the read step's `read` callback, which calls
// bill-analysis's `readPage` through the configured adapter. bill-analysis's pool offers no call to
// recycle a reader whose call was dropped, so none is asked for (recorded in code-summary.md).
import "@/units/case-processing/boundary";
import type { Millis, ProcessingClock } from "@/units/case-processing/boundary";

/** Readers per worker and pages in flight per job (D-CD15; bill-analysis NFR1.1). */
export const READERS_PER_WORKER = 6;
export const PAGES_IN_FLIGHT_PER_JOB = 6;

/** One job's reading, as the scheduler hands it back. */
export interface Reading {
  /** Resolves with the time the job's read budget starts. */
  readonly budgetStart: Promise<Millis>;
  /** Resolves once every page was handed out and its call settled. */
  readonly finished: Promise<void>;
  /** Ends the reading: no page is handed out any more; calls in flight keep their readers. */
  end(): void;
  /** Pages handed out whose call has not settled. */
  readonly inFlight: number;
}

interface ReadingJob<P> {
  readonly queue: P[];
  inFlight: number;
  ended: boolean;
  budgetStarted: boolean;
  readonly startBudget: (at: Millis) => void;
  readonly finish: () => void;
  readonly read: (page: P) => Promise<void>;
}

/** What the scheduler is built with. */
export interface ReaderSchedulerOptions {
  readonly clock: ProcessingClock;
  readonly readers?: number;
  readonly perJob?: number;
}

/** The reader sharing of one worker (all its job slots share it). */
export class ReaderScheduler {
  private readonly jobs: ReadingJob<unknown>[] = [];
  private busy = 0;
  private readonly readers: number;
  private readonly perJob: number;

  constructor(private readonly options: ReaderSchedulerOptions) {
    this.readers = options.readers ?? READERS_PER_WORKER;
    this.perJob = options.perJob ?? PAGES_IN_FLIGHT_PER_JOB;
  }

  /** Readers whose call has not settled, across every job. */
  get readersBusy(): number {
    return this.busy;
  }

  /** Jobs still reading, earliest first. */
  get readingJobs(): number {
    return this.jobs.length;
  }

  /** Opens a job's reading of `pages`; `read` does one page's work and never rejects. */
  open<P>(pages: readonly P[], read: (page: P) => Promise<void>): Reading {
    let startBudget!: (at: Millis) => void;
    let finish!: () => void;
    const budgetStart = new Promise<Millis>((resolve) => (startBudget = resolve));
    const finished = new Promise<void>((resolve) => (finish = resolve));
    const job: ReadingJob<P> = {
      queue: [...pages],
      inFlight: 0,
      ended: false,
      budgetStarted: false,
      startBudget,
      finish,
      read,
    };
    this.jobs.push(job as ReadingJob<unknown>);
    this.pump();
    return {
      budgetStart,
      finished,
      end: () => this.endJob(job as ReadingJob<unknown>),
      get inFlight() {
        return job.inFlight;
      },
    };
  }

  private endJob(job: ReadingJob<unknown>): void {
    if (job.ended) return;
    job.ended = true;
    job.queue.length = 0;
    const at = this.jobs.indexOf(job);
    if (at >= 0) this.jobs.splice(at, 1);
    this.pump();
  }

  /** Hands free readers to the earliest jobs, then starts any budget that may start. */
  private pump(): void {
    for (;;) {
      if (this.busy >= this.readers) break;
      const job = this.jobs.find((j) => j.queue.length > 0 && j.inFlight < this.perJob);
      if (!job) break;
      this.handOut(job, job.queue.shift());
    }
    this.startBudgets();
  }

  private handOut(job: ReadingJob<unknown>, page: unknown): void {
    this.busy += 1;
    job.inFlight += 1;
    void Promise.resolve()
      .then(() => job.read(page))
      .catch(() => undefined)
      .finally(() => {
        this.busy -= 1;
        job.inFlight -= 1;
        if (!job.ended && job.queue.length === 0 && job.inFlight === 0) {
          job.finish();
          this.endJob(job);
          return;
        }
        this.pump();
      });
  }

  /**
   * The earliest reading job's budget starts once it can have every reader it needs (R-16): its
   * own calls in flight plus the free readers cover six, or its unread pages if fewer.
   */
  private startBudgets(): void {
    const earliest = this.jobs[0];
    if (!earliest || earliest.budgetStarted) return;
    const unread = earliest.queue.length + earliest.inFlight;
    const needed = Math.min(this.perJob, unread);
    const canHave = Math.min(this.perJob, earliest.inFlight + (this.readers - this.busy));
    if (canHave >= needed) {
      earliest.budgetStarted = true;
      earliest.startBudget(this.options.clock.now());
    }
    if (unread === 0 && !earliest.ended) {
      earliest.finish();
      this.endJob(earliest);
    }
  }
}

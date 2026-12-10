// The fake store for the attempt-rule tests (findings-report plan Step 16): the in-memory store
// with a fake clock, per-call delays, failure injection and the interleaving scheduler.
import type { Result } from "@/contracts/types/errors";
import { fail } from "@/contracts/server/errors/result";
import type { Clock } from "@/units/findings-report/publish/deadline";
import { InMemoryReportStore } from "@/units/findings-report/store/inMemoryReportStore";
import type { ReportStore } from "@/units/findings-report/store/reportStore";
import {
  immediateScheduler,
  interleavingScheduler,
  type Scheduler,
} from "@/units/findings-report/store/scheduler";

interface Timer {
  readonly at: number;
  readonly seq: number;
  readonly resolve: () => void;
}

/**
 * A clock whose time moves only when nothing is running: when every store call is either done or
 * waiting on the clock, and the event loop has been idle for a few turns, it jumps to the next
 * timer and fires it. Real work (hashing, building) therefore takes no fake time.
 */
export class FakeClock implements Clock {
  private time = Date.parse("2026-03-12T09:00:00.000Z");
  private timers: Timer[] = [];
  private seq = 0;
  private idle = 0;
  private stopped = false;
  /** Store calls running and not waiting on the clock. */
  busy = 0;

  constructor() {
    setImmediate(this.tick);
  }

  now(): number {
    return this.time;
  }

  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal?.aborted) return;
      const timer: Timer = { at: this.time + Math.max(0, ms), seq: this.seq++, resolve };
      this.timers.push(timer);
      this.idle = 0;
      signal?.addEventListener(
        "abort",
        () => {
          this.timers = this.timers.filter((t) => t !== timer);
        },
        { once: true },
      );
    });
  }

  /** Moves time on by `ms` at once, firing every timer that falls due. */
  advance(ms: number): void {
    this.time += ms;
    const due = this.timers.filter((t) => t.at <= this.time);
    this.timers = this.timers.filter((t) => t.at > this.time);
    for (const t of due) t.resolve();
  }

  /** Stops the clock's loop (after each test). */
  stop(): void {
    this.stopped = true;
  }

  private readonly tick = () => {
    if (this.stopped) return;
    if (this.busy === 0 && this.timers.length > 0) {
      this.idle += 1;
      if (this.idle >= 3) {
        this.timers.sort((a, b) => a.at - b.at || a.seq - b.seq);
        const next = this.timers.shift()!;
        this.time = Math.max(this.time, next.at);
        this.idle = 0;
        next.resolve();
      }
    } else {
      this.idle = 0;
    }
    setImmediate(this.tick);
  };
}

type Method = keyof ReportStore;

/** What to do with one call: answer it, answer it late, fail it or never answer. */
export type Fault =
  | { readonly kind: "fail"; readonly code: "STORE_UNAVAILABLE" | "INTERNAL" }
  | { readonly kind: "hang" };

/** Options for one fake store. */
export interface FakeStoreOptions {
  /** A seed for the interleaving scheduler; the immediate scheduler when absent. */
  readonly seed?: number;
}

/** The fake store: every `ReportStore` call, with delays and faults on the fake clock. */
export class FakeStore implements ReportStore {
  readonly inner: InMemoryReportStore;
  private readonly delays = new Map<Method, number>();
  private faultFor: (method: Method, call: number) => Fault | undefined = () => undefined;
  private readonly calls = new Map<Method, number>();
  /** Every call made, in order, for the tests to inspect. */
  readonly log: Method[] = [];
  /** Runs just before a call reaches the inner store (to open a third build mid-step). */
  before: (method: Method) => Promise<void> = async () => {};

  constructor(
    readonly clock: FakeClock,
    options: FakeStoreOptions = {},
  ) {
    const scheduler: Scheduler =
      options.seed === undefined ? immediateScheduler : interleavingScheduler(options.seed);
    this.inner = new InMemoryReportStore(scheduler);
  }

  /** Every later call of `method` waits `ms` of the fake clock first. */
  delay(method: Method, ms: number): this {
    this.delays.set(method, ms);
    return this;
  }

  /** Decides a fault for each call by method and its 1-based number for that method. */
  faults(decide: (method: Method, call: number) => Fault | undefined): this {
    this.faultFor = decide;
    return this;
  }

  /** Every later call never answers. */
  die(): this {
    return this.faults(() => ({ kind: "hang" }));
  }

  /** Every later call answers again. */
  heal(): this {
    return this.faults(() => undefined);
  }

  private async run<T>(method: Method, call: () => Promise<Result<T>>): Promise<Result<T>> {
    const n = (this.calls.get(method) ?? 0) + 1;
    this.calls.set(method, n);
    this.log.push(method);
    const fault = this.faultFor(method, n);
    if (fault?.kind === "hang") return new Promise<Result<T>>(() => {});
    const ms = this.delays.get(method);
    if (ms) await this.clock.sleep(ms);
    if (fault?.kind === "fail") return fail(fault.code, "injected fault");
    await this.before(method);
    this.clock.busy += 1;
    try {
      return await call();
    } finally {
      this.clock.busy -= 1;
    }
  }

  readPointer: ReportStore["readPointer"] = (s) =>
    this.run("readPointer", () => this.inner.readPointer(s));
  openRevision: ReportStore["openRevision"] = (s, e, r) =>
    this.run("openRevision", () => this.inner.openRevision(s, e, r));
  writeChunk: ReportStore["writeChunk"] = (s, r, p, i, c) =>
    this.run("writeChunk", () => this.inner.writeChunk(s, r, p, i, c));
  writeHeader: ReportStore["writeHeader"] = (s, h) =>
    this.run("writeHeader", () => this.inner.writeHeader(s, h));
  readHeader: ReportStore["readHeader"] = (s, r) =>
    this.run("readHeader", () => this.inner.readHeader(s, r));
  readChunks: ReportStore["readChunks"] = (s, h) =>
    this.run("readChunks", () => this.inner.readChunks(s, h));
  publish: ReportStore["publish"] = (s, r, f) =>
    this.run("publish", () => this.inner.publish(s, r, f));
  deleteRevision: ReportStore["deleteRevision"] = (s, r) =>
    this.run("deleteRevision", () => this.inner.deleteRevision(s, r));
  deleteRevisionsBelow: ReportStore["deleteRevisionsBelow"] = (s, r) =>
    this.run("deleteRevisionsBelow", () => this.inner.deleteRevisionsBelow(s, r));
  sweepAtOpen: ReportStore["sweepAtOpen"] = (s, r) =>
    this.run("sweepAtOpen", () => this.inner.sweepAtOpen(s, r));
  readFirstLook: ReportStore["readFirstLook"] = (s) =>
    this.run("readFirstLook", () => this.inner.readFirstLook(s));
  readMarks: ReportStore["readMarks"] = (s) => this.run("readMarks", () => this.inner.readMarks(s));
  replaceMarks: ReportStore["replaceMarks"] = (s, m) =>
    this.run("replaceMarks", () => this.inner.replaceMarks(s, m));
  closeSession: ReportStore["closeSession"] = (s) =>
    this.run("closeSession", () => this.inner.closeSession(s));
  listSession: ReportStore["listSession"] = (s) =>
    this.run("listSession", () => this.inner.listSession(s));
  deleteSession: ReportStore["deleteSession"] = (s) =>
    this.run("deleteSession", () => this.inner.deleteSession(s));
  confirmEmpty: ReportStore["confirmEmpty"] = (s) =>
    this.run("confirmEmpty", () => this.inner.confirmEmpty(s));
}

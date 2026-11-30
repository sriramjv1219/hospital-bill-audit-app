import "server-only";
import { spawn, type ChildProcess } from "node:child_process";
import type { Result } from "@/contracts/types/errors";
import type { ReadPageAdapterInput } from "@/contracts/types/interfaces/c6";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import {
  decodeAnswer,
  encodeRequest,
  FrameReader,
  isHealthyHello,
} from "@/units/bill-analysis/reading/channel";
import type { ReaderEngine } from "@/units/bill-analysis/reading/gateway";

/** What the pool is built with (security-design.md section 2; NFR Design Q1 A). */
export interface PoolOptions {
  /** The reader program, for example `docker run --rm -i --network none <image>` or `node reader/src/main.ts`. */
  readonly command: string;
  readonly args: readonly string[];
  /** The engine name the gateway checks, for example `pdfjs-text+tesseract-js`. */
  readonly name: string;
  /** Extra environment for the reader; nothing else of the worker's environment is passed on. */
  readonly env?: Readonly<Record<string, string>>;
  readonly size?: number;
  readonly pagesPerProcess?: number;
  readonly attemptTimeoutMs?: number;
  readonly startTimeoutMs?: number;
}

/** Six long-running reader processes by default, each recycled after 200 pages. */
export const DEFAULT_POOL_SIZE = 6;
export const PAGES_PER_PROCESS = 200;
/** One attempt's time limit, as the bill-reader policy (contracts BR9.2). */
export const ATTEMPT_TIMEOUT_MS = 120_000;
const START_TIMEOUT_MS = 60_000;

/** Why a process was replaced; these are the pool's reason codes in logs. */
export const REPLACEMENT_REASONS = [
  "crash",
  "timeout",
  "malformed",
  "recycle",
  "start-failed",
] as const;
type ReplacementReason = (typeof REPLACEMENT_REASONS)[number];

type Answer =
  | { readonly kind: "answer"; readonly value: Record<string, unknown> }
  | { readonly kind: "crash" | "timeout" | "malformed" };

/** One reader process: one page at a time over its standard input and output. */
class ReaderProcess {
  pages = 0;
  private readonly frames = new FrameReader();
  private waiting: ((answer: Answer) => void) | undefined;
  private exited = false;

  private constructor(private readonly child: ChildProcess) {
    child.stdout?.on("data", (chunk: Buffer) => this.onData(chunk));
    child.on("exit", () => this.onExit());
    child.on("error", () => this.onExit());
    // The reader's standard error carries only an exit or error code; it is never logged (NFR8.1).
    child.stderr?.resume();
    child.stdin?.on("error", () => this.onExit());
  }

  /** Starts a process and waits for a passing self-check, or refuses it. */
  static start(options: PoolOptions): Promise<ReaderProcess | undefined> {
    let child: ChildProcess;
    try {
      child = spawn(options.command, [...options.args], {
        stdio: ["pipe", "pipe", "pipe"],
        env: { PATH: process.env.PATH ?? "", ...options.env } as unknown as NodeJS.ProcessEnv,
      });
    } catch {
      return Promise.resolve(undefined);
    }
    const reader = new ReaderProcess(child);
    return reader.await(options.startTimeoutMs ?? START_TIMEOUT_MS).then((hello) => {
      if (hello.kind === "answer" && isHealthyHello(hello.value)) return reader;
      reader.kill(); // a process whose self-check can open a socket is never used (NFR7.5)
      return undefined;
    });
  }

  /** Sends one page and waits for its answer within the time limit. */
  send(input: ReadPageAdapterInput, timeoutMs: number): Promise<Answer> {
    if (this.exited) return Promise.resolve({ kind: "crash" });
    const answer = this.await(timeoutMs);
    this.child.stdin?.write(
      encodeRequest({
        pageNumber: input.pageNumber,
        documentType: input.documentType,
        pageImage: input.pageImage,
      }),
    );
    return answer;
  }

  kill(): void {
    if (!this.exited) this.child.kill("SIGKILL");
    this.exited = true;
  }

  get alive(): boolean {
    return !this.exited;
  }

  private await(timeoutMs: number): Promise<Answer> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => this.settle({ kind: "timeout" }), timeoutMs);
      timer.unref?.();
      this.waiting = (answer) => {
        clearTimeout(timer);
        resolve(answer);
      };
    });
  }

  private settle(answer: Answer): void {
    const waiting = this.waiting;
    this.waiting = undefined;
    waiting?.(answer);
  }

  private onData(chunk: Buffer): void {
    const frames = this.frames.push(chunk);
    if (frames === "malformed") return this.settle({ kind: "malformed" });
    for (const frame of frames) {
      const value = decodeAnswer(frame);
      this.settle(value === "malformed" ? { kind: "malformed" } : { kind: "answer", value });
    }
  }

  private onExit(): void {
    this.exited = true;
    this.settle({ kind: "crash" });
  }
}

const READER_CODES: Readonly<Record<string, "READ_REJECTED" | "INTERNAL">> = {
  VALIDATION_FAILED: "READ_REJECTED",
  READ_REJECTED: "READ_REJECTED",
  INTERNAL: "INTERNAL",
};

/**
 * The reader pool (security-design.md section 2; NFR3.1, NFR7.5): long-running reader
 * processes, one page each at a time. A process is replaced after 200 pages, a crash, a
 * malformed answer or an attempt over the time limit; the replacement is started before the
 * old process is ended, so the pool stays full. A process whose start-up self-check fails is
 * refused. When no process can start, the pool reports itself unhealthy so the supervisor
 * restarts the worker.
 */
export class ReaderPool implements ReaderEngine {
  readonly name: string;
  private readonly idle: ReaderProcess[] = [];
  private readonly busy = new Set<ReaderProcess>();
  private readonly queue: ((reader: ReaderProcess | undefined) => void)[] = [];
  private healthy = false;
  private stopped = false;
  private starting: Promise<Result<void>> | undefined;
  private startSettled = false;

  constructor(private readonly options: PoolOptions) {
    this.name = options.name;
  }

  private get size(): number {
    return this.options.size ?? DEFAULT_POOL_SIZE;
  }

  /** Starts the processes; `SERVICE_UNAVAILABLE` when none could start. Pages wait for it. */
  start(): Promise<Result<void>> {
    this.starting ??= this.startProcesses().finally(() => {
      this.startSettled = true;
    });
    return this.starting;
  }

  private async startProcesses(): Promise<Result<void>> {
    const started = await Promise.all(
      Array.from({ length: this.size }, () => ReaderProcess.start(this.options)),
    );
    for (const reader of started) if (reader) this.idle.push(reader);
    this.healthy = this.idle.length > 0;
    if (!this.healthy) {
      log("reader.pool.unhealthy", { count: 0 });
      return fail("SERVICE_UNAVAILABLE", "no reader process could start");
    }
    return okVoid();
  }

  /** True while at least one process is running (the worker's health check). */
  isHealthy(): boolean {
    return this.healthy && !this.stopped;
  }

  /** True when a process is free now (the probe never queues behind real pages, NFR3.2). */
  hasIdle(): boolean {
    return this.idle.length > 0 && !this.stopped;
  }

  /** Processes running now (tests). */
  processCount(): number {
    return this.idle.length + this.busy.size;
  }

  async readPage(input: ReadPageAdapterInput): Promise<Result<unknown>> {
    if (this.starting && !this.startSettled) await this.starting;
    const reader = await this.take();
    return reader ? this.readWith(reader, input) : this.unavailable();
  }

  /** Reads on a free process only; fails at once when every process is busy (the probe). */
  readOnIdle(input: ReadPageAdapterInput): Promise<Result<unknown>> {
    const reader = this.idle.shift();
    if (!reader) return Promise.resolve(fail("SERVICE_UNAVAILABLE", "no idle reader process"));
    this.busy.add(reader);
    return this.readWith(reader, input);
  }

  /** Ends every process. */
  stop(): void {
    this.stopped = true;
    for (const reader of [...this.idle, ...this.busy]) reader.kill();
    this.idle.length = 0;
    this.busy.clear();
    for (const waiting of this.queue.splice(0)) waiting(undefined);
  }

  private unavailable(): Result<unknown> {
    return fail("SERVICE_UNAVAILABLE", "no reader process is running");
  }

  private take(): Promise<ReaderProcess | undefined> {
    if (this.stopped) return Promise.resolve(undefined);
    const reader = this.idle.shift();
    if (reader) {
      this.busy.add(reader);
      return Promise.resolve(reader);
    }
    if (this.processCount() === 0) return Promise.resolve(undefined);
    return new Promise((resolve) => this.queue.push(resolve));
  }

  private release(reader: ReaderProcess): void {
    this.busy.delete(reader);
    if (this.stopped) return reader.kill();
    const waiting = this.queue.shift();
    if (waiting) {
      this.busy.add(reader);
      waiting(reader);
      return;
    }
    this.idle.push(reader);
  }

  private async readWith(
    reader: ReaderProcess,
    input: ReadPageAdapterInput,
  ): Promise<Result<unknown>> {
    const answer = await reader.send(input, this.options.attemptTimeoutMs ?? ATTEMPT_TIMEOUT_MS);
    reader.pages += 1;
    if (answer.kind !== "answer") {
      await this.replace(reader, answer.kind);
      const code =
        answer.kind === "timeout"
          ? "READ_TIMEOUT"
          : answer.kind === "crash"
            ? "SERVICE_UNAVAILABLE"
            : "INTERNAL";
      return fail(code, `reader attempt failed: ${answer.kind}`);
    }
    const result = this.resultOf(answer.value);
    if (reader.pages >= (this.options.pagesPerProcess ?? PAGES_PER_PROCESS)) {
      await this.replace(reader, "recycle");
    } else {
      this.release(reader);
    }
    return result;
  }

  private resultOf(value: Record<string, unknown>): Result<unknown> {
    if (value.ok === true && "reading" in value) return ok(value.reading);
    if (value.ok === false && typeof value.code === "string") {
      return fail(READER_CODES[value.code] ?? "INTERNAL", "reader refused the page");
    }
    return fail("INTERNAL", "reader answer had no reading");
  }

  /** Starts the replacement first, then ends the old process (security-design.md section 2). */
  private async replace(old: ReaderProcess, reason: ReplacementReason): Promise<void> {
    this.busy.delete(old);
    const fresh = this.stopped ? undefined : await ReaderProcess.start(this.options);
    old.kill();
    log("reader.pool.process-replaced", { reasonCode: reason });
    if (fresh) {
      this.release(fresh);
    } else if (this.processCount() === 0) {
      this.healthy = false;
      log("reader.pool.unhealthy", { count: 0 });
      for (const waiting of this.queue.splice(0)) waiting(undefined);
    }
  }
}

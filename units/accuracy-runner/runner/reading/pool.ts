import "server-only";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import type { Result } from "@/contracts/types/errors";
import type {
  AccuracyReaderEngine,
  ReadAccuracyPageInput,
} from "@/contracts/types/interfaces/units";
import { fail, ok } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import type { POOL_REASONS } from "@/units/accuracy-runner/shared/logLabels";
import { FrameReader, decodeAnswer, encodeRequest, isHealthyHello } from "./channel";

/*
 * The runner's reader pool (accuracy-runner plan Step 9; security-design.md section 6; D-CD6). It
 * runs the in-container reader processes (`/nodejs/bin/node /reader/src/main.ts`) behind
 * bill-analysis's reader gateway, which checks every page and answer and applies the 120 s limit
 * and the 3 retries. A process reads one page at a time. It is replaced after 200 pages, after a
 * crash, after a malformed answer and after an attempt over the time limit. Each process has its
 * own scratch folder under `/reader-tmp`, cleared after every page. The reader's standard error
 * carries only a code and is never read or logged (NFR8.1).
 */

/** Four processes by default, set from the launcher's settings (NFR4.5). */
export const DEFAULT_POOL_SIZE = 4;
/** A reader process is replaced after this many pages (NFR4.5; section 6). */
export const PAGES_PER_PROCESS = 200;
/** One page attempt is stopped after this long, and the process replaced (section 6). */
export const ATTEMPT_TIMEOUT_MS = 120_000;
const START_TIMEOUT_MS = 60_000;

/** The reader pool's settings: the command, its folders and limits (NFR4.5; section 7). */
export interface PoolOptions {
  readonly command: string;
  readonly args: readonly string[];
  /** The engine name the gateway checks against the approved list (e.g. `pdfjs-text+tesseract-js`). */
  readonly name: string;
  /** The folder under which each process gets its own scratch folder (`/reader-tmp/proc`). */
  readonly scratchRoot: string;
  /** Extra environment; nothing else of the runner's environment is passed on. */
  readonly env?: Readonly<Record<string, string>>;
  readonly size?: number;
  readonly pagesPerProcess?: number;
  readonly attemptTimeoutMs?: number;
  readonly startTimeoutMs?: number;
}

type ReplacementReason = (typeof POOL_REASONS)[number];
type Answer =
  | { readonly kind: "answer"; readonly value: Record<string, unknown> }
  | { readonly kind: "crash" | "timeout" | "malformed" };

/**
 * Removes every file under a scratch folder, keeping the folders (security-design section 7). The
 * reader makes its own private temp area inside the scratch folder when it starts and keeps it for
 * its whole life (`reader/src/tempDir.ts`), so removing that folder would end the reader at its next
 * page; its files are what a page leaves, and they all go.
 */
function clear(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) clear(full);
    else rmSync(full, { force: true });
  }
}

class ReaderProcess {
  pages = 0;
  private readonly frames = new FrameReader();
  private waiting: ((answer: Answer) => void) | undefined;
  private exited = false;

  private constructor(
    private readonly child: ChildProcess,
    readonly scratch: string,
  ) {
    child.stdout?.on("data", (chunk: Buffer) => this.onData(chunk));
    child.on("exit", () => this.onExit());
    child.on("error", () => this.onExit());
    child.stderr?.resume();
    child.stdin?.on("error", () => this.onExit());
  }

  static start(options: PoolOptions, scratch: string): Promise<ReaderProcess | undefined> {
    mkdirSync(scratch, { recursive: true, mode: 0o700 });
    let child: ChildProcess;
    try {
      child = spawn(options.command, [...options.args], {
        stdio: ["pipe", "pipe", "pipe"],
        env: {
          PATH: process.env.PATH ?? "",
          ...options.env,
          READER_TMP: scratch,
        } as unknown as NodeJS.ProcessEnv,
      });
    } catch {
      return Promise.resolve(undefined);
    }
    const reader = new ReaderProcess(child, scratch);
    return reader.await(options.startTimeoutMs ?? START_TIMEOUT_MS).then((hello) => {
      if (hello.kind === "answer" && isHealthyHello(hello.value)) return reader;
      reader.kill();
      return undefined;
    });
  }

  send(input: ReadAccuracyPageInput, timeoutMs: number): Promise<Answer> {
    if (this.exited) return Promise.resolve({ kind: "crash" });
    const answer = this.await(timeoutMs);
    this.child.stdin?.write(encodeRequest(input.pageNumber, input.documentType, input.pageImage));
    return answer;
  }

  kill(): void {
    if (!this.exited) this.child.kill("SIGKILL");
    this.exited = true;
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

/** The reader pool behind the gateway (plan Step 9). */
export class AccuracyReaderPool implements AccuracyReaderEngine {
  readonly name: string;
  private readonly idle: ReaderProcess[] = [];
  private readonly busy = new Set<ReaderProcess>();
  private readonly queue: ((reader: ReaderProcess | undefined) => void)[] = [];
  private stopped = false;
  private nextSlot = 0;
  /** How many processes were replaced, for the run log (Infrastructure Design). */
  replacements = 0;
  /** Pages answered, for the timing figures. */
  pagesRead = 0;

  constructor(private readonly options: PoolOptions) {
    this.name = options.name;
  }

  private scratchFor(): string {
    this.nextSlot += 1;
    return path.join(this.options.scratchRoot, `p${this.nextSlot}`);
  }

  /** Starts the processes; `SERVICE_UNAVAILABLE` when none could start. */
  async start(): Promise<Result<void>> {
    const size = this.options.size ?? DEFAULT_POOL_SIZE;
    const started = await Promise.all(
      Array.from({ length: size }, () => ReaderProcess.start(this.options, this.scratchFor())),
    );
    for (const reader of started) if (reader) this.idle.push(reader);
    if (this.idle.length === 0) return fail("SERVICE_UNAVAILABLE", "no reader process could start");
    return ok(undefined);
  }

  /** Processes running now (tests). */
  processCount(): number {
    return this.idle.length + this.busy.size;
  }

  async readPage(input: ReadAccuracyPageInput): Promise<Result<unknown>> {
    const reader = await this.take();
    if (!reader) return fail("SERVICE_UNAVAILABLE", "no reader process is running");
    const answer = await reader.send(input, this.options.attemptTimeoutMs ?? ATTEMPT_TIMEOUT_MS);
    reader.pages += 1;
    try {
      clear(reader.scratch);
    } catch {
      // A scratch folder that cannot be cleared is never reused.
      await this.replace(reader, "crash");
      return fail("INTERNAL", "reader scratch folder could not be cleared");
    }
    if (answer.kind !== "answer") {
      await this.replace(reader, answer.kind);
      const code =
        answer.kind === "timeout"
          ? "READ_TIMEOUT"
          : answer.kind === "crash"
            ? "SERVICE_UNAVAILABLE"
            : "INTERNAL";
      return fail(code, "reader attempt failed");
    }
    this.pagesRead += 1;
    const result = this.resultOf(answer.value);
    if (reader.pages >= (this.options.pagesPerProcess ?? PAGES_PER_PROCESS)) {
      await this.replace(reader, "recycle");
    } else {
      this.release(reader);
    }
    return result;
  }

  /** Ends every process and removes the scratch folders. */
  stop(): void {
    this.stopped = true;
    for (const reader of [...this.idle, ...this.busy]) {
      reader.kill();
      rmSync(reader.scratch, { recursive: true, force: true });
    }
    this.idle.length = 0;
    this.busy.clear();
    for (const waiting of this.queue.splice(0)) waiting(undefined);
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

  private resultOf(value: Record<string, unknown>): Result<unknown> {
    if (value.ok === true && "reading" in value) return ok(value.reading);
    if (value.ok === false && typeof value.code === "string") {
      return fail(READER_CODES[value.code] ?? "INTERNAL", "reader refused the page");
    }
    return fail("INTERNAL", "reader answer had no reading");
  }

  /** Starts the replacement first, then ends the old process and removes its scratch folder. */
  private async replace(old: ReaderProcess, reason: ReplacementReason): Promise<void> {
    this.busy.delete(old);
    const fresh = this.stopped
      ? undefined
      : await ReaderProcess.start(this.options, this.scratchFor());
    old.kill();
    rmSync(old.scratch, { recursive: true, force: true });
    this.replacements += 1;
    log("reader.pool.process-replaced", { reasonCode: fresh ? reason : "start-failed" });
    if (fresh) {
      this.release(fresh);
    } else if (this.processCount() === 0) {
      for (const waiting of this.queue.splice(0)) waiting(undefined);
    }
  }
}

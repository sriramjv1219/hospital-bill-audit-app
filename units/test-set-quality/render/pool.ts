import "server-only";
import type { Result } from "@/contracts/types/errors";
import { fail, ok } from "@/contracts/server/errors/result";
import { log } from "@/contracts/server/log/logger";
import {
  encodeRequest,
  parseAnswer,
  type RenderFlags,
  type RenderOutcomeKind,
  type RenderRequest,
} from "@/units/test-set-quality/render/protocol";

/*
 * The renderer pool (security-design section 5; reliability-design section 1; NFR1.2, NFR7.7;
 * code-generation Step 15). At most 2 renderers in flight per process, at most 10 requests waiting,
 * and a wait over 10 s answers `STORE_UNAVAILABLE`. A warm pool of 2 renderers is started ahead,
 * and every renderer is discarded after one file, so start-up time stays off the request path and
 * no file ever shares a process with another. A page that takes over 20 s kills its renderer and
 * ends with outcome `timeout`.
 */

/** How a renderer process ended. */
export type ProcessExit = "normal" | "memory" | "killed" | "crashed";

/** What a renderer wrote and how it ended. */
export interface ProcessEnd {
  readonly stdout: Uint8Array;
  readonly exit: ProcessExit;
}

/** One renderer process, started ahead and used for exactly one file. */
export interface RendererProcess {
  /** Writes the request line and the file, closes its input and resolves when the process ends. */
  run(requestLine: Uint8Array, file: Uint8Array): Promise<ProcessEnd>;
  /** Ends the process at once. */
  kill(): void;
}

/** How renderer processes are started: a child process, or the launcher's socket. */
export interface RendererTransport {
  /** Starts (or, for the socket, prepares) one renderer. */
  spawn(): RendererProcess;
}

/** The result of one render. */
export type RenderOutcome =
  | {
      readonly outcome: "ok";
      readonly pageCount?: number;
      readonly flags?: RenderFlags;
      readonly png?: Uint8Array;
    }
  | { readonly outcome: Exclude<RenderOutcomeKind, "ok"> };

/** What the unit asks of the renderer. */
export interface Renderer {
  /** A PDF's page count and flags, with page 1's picture: the upload's one-page check. */
  check(file: Uint8Array, requestId: string): Promise<Result<RenderOutcome>>;
  /** One page's picture. */
  page(file: Uint8Array, page: number, requestId: string): Promise<Result<RenderOutcome>>;
}

/** The pool's limits (security-design section 5). */
export const RENDERER_LIMITS = {
  maxInFlight: 2,
  maxQueue: 10,
  waitMs: 10_000,
  pageLimitMs: 20_000,
  warm: 2,
} as const;

/** Options of the pool; tests shorten the times. */
export interface RendererPoolOptions {
  readonly transport: RendererTransport;
  readonly maxInFlight?: number;
  readonly maxQueue?: number;
  readonly waitMs?: number;
  readonly pageLimitMs?: number;
  readonly warm?: number;
  readonly now?: () => number;
}

interface Waiter {
  readonly resolve: (granted: boolean) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

/** The renderer pool of one process. */
export class RendererPool implements Renderer {
  private inFlight = 0;
  private readonly waiting: Waiter[] = [];
  private readonly warmPool: RendererProcess[] = [];
  private stopped = false;
  private readonly limits: Required<Omit<RendererPoolOptions, "transport" | "now">>;
  private readonly now: () => number;

  constructor(private readonly options: RendererPoolOptions) {
    this.limits = {
      maxInFlight: options.maxInFlight ?? RENDERER_LIMITS.maxInFlight,
      maxQueue: options.maxQueue ?? RENDERER_LIMITS.maxQueue,
      waitMs: options.waitMs ?? RENDERER_LIMITS.waitMs,
      pageLimitMs: options.pageLimitMs ?? RENDERER_LIMITS.pageLimitMs,
      warm: options.warm ?? RENDERER_LIMITS.warm,
    };
    this.now = options.now ?? Date.now;
  }

  /** Renderers waiting in the warm pool (tests and the pool gauge). */
  get warmCount(): number {
    return this.warmPool.length;
  }

  /** Requests waiting for a renderer (the `test_set_renderer_pool_waiting` gauge). */
  get waitingCount(): number {
    return this.waiting.length;
  }

  /** Starts the warm pool. */
  start(): void {
    this.refill();
  }

  /** Ends every warm renderer and refuses further work. */
  stop(): void {
    this.stopped = true;
    for (const process of this.warmPool.splice(0)) process.kill();
    for (const waiter of this.waiting.splice(0)) {
      clearTimeout(waiter.timer);
      waiter.resolve(false);
    }
  }

  private refill(): void {
    while (!this.stopped && this.warmPool.length < this.limits.warm) {
      this.warmPool.push(this.options.transport.spawn());
    }
  }

  private take(): RendererProcess {
    const process = this.warmPool.shift() ?? this.options.transport.spawn();
    this.refill();
    return process;
  }

  private acquire(): Promise<boolean> {
    if (this.stopped) return Promise.resolve(false);
    if (this.inFlight < this.limits.maxInFlight) {
      this.inFlight += 1;
      return Promise.resolve(true);
    }
    if (this.waiting.length >= this.limits.maxQueue) return Promise.resolve(false);
    return new Promise<boolean>((resolve) => {
      const waiter: Waiter = {
        resolve,
        timer: setTimeout(() => {
          const index = this.waiting.indexOf(waiter);
          if (index >= 0) this.waiting.splice(index, 1);
          resolve(false);
        }, this.limits.waitMs),
      };
      this.waiting.push(waiter);
      log("test-set.renderer-pool", { count: this.waiting.length });
    });
  }

  private release(): void {
    const next = this.waiting.shift();
    if (next) {
      clearTimeout(next.timer);
      next.resolve(true);
      return;
    }
    this.inFlight -= 1;
  }

  private async render(request: RenderRequest, file: Uint8Array): Promise<Result<RenderOutcome>> {
    const granted = await this.acquire();
    if (!granted) return fail("STORE_UNAVAILABLE", "renderer queue full or wait too long");
    const started = this.now();
    let outcome: RenderOutcome;
    try {
      outcome = await this.runOne(request, file);
    } finally {
      this.release();
    }
    log("test-set.render", {
      testSetOutcome: outcome.outcome,
      durationMs: this.now() - started,
    });
    return ok(outcome);
  }

  private async runOne(request: RenderRequest, file: Uint8Array): Promise<RenderOutcome> {
    const process = this.take();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<"timeout">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), this.limits.pageLimitMs);
    });
    try {
      const end = await Promise.race([process.run(encodeRequest(request), file), timedOut]);
      if (end === "timeout") return { outcome: "timeout" };
      if (end.exit === "memory") return { outcome: "memory" };
      if (end.exit !== "normal") return { outcome: "refused" };
      const answer = parseAnswer(end.stdout, request.requestId);
      if (!answer.ok) return { outcome: "refused" };
      const { header, png } = answer.value;
      if (header.outcome !== "ok") return { outcome: header.outcome };
      return {
        outcome: "ok",
        ...(header.pageCount !== undefined ? { pageCount: header.pageCount } : {}),
        ...(header.flags ? { flags: header.flags } : {}),
        ...(png ? { png } : {}),
      };
    } finally {
      clearTimeout(timer);
      // Discarded after one file, whatever happened (security-design section 5).
      process.kill();
    }
  }

  check(file: Uint8Array, requestId: string): Promise<Result<RenderOutcome>> {
    return this.render({ requestId, mode: "check" }, file);
  }

  page(file: Uint8Array, page: number, requestId: string): Promise<Result<RenderOutcome>> {
    return this.render({ requestId, mode: "page", page }, file);
  }
}

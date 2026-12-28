// session-privacy's two-process harness (code-generation Step 37; reliability-design sections 4, 9,
// 10 and 13; NFR3.8, NFR3.11, NFR3.13, NFR14.4). On a session-privacy database of its own (and, for
// the run lock, a case-processing database of its own) on the throwaway PostgreSQL server, it starts
// the app side and one or more workers as separate Node processes (spChild.ts):
//   - the app process: the C7 facade and the end requests, on the `session_privacy_app` store;
//   - each worker: the sweep on the `session_privacy_worker` store, run on command or every interval
//     under case-processing's PostgreSQL run lock.
// The other units are stubs in each process that ask this one over IPC, so one synthetic world
// answers every call. A test can fail, hang or delay a call, hold it at a named point (`pause`),
// and kill any process (`SIGKILL`) or stop it as the host does (`SIGTERM`). A call held by a pause
// whose process was killed meanwhile is never applied: the stub unit never saw it. Every session,
// answer and owner row is made up; no bill exists anywhere here.
import { fork, type ChildProcess } from "node:child_process";
import path from "node:path";
import type { ErrorCode, Result } from "@/contracts/types/errors";
import type { SessionId } from "@/contracts/types/ids";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import { createCpTestDatabase, type CpTestDatabase } from "../case-processing/cpDbHarness";
import { createSpTestDatabase, type SpTestDatabase } from "./spDbHarness";
import type { ReportSummary, SpChildMessage, SpChildSpec } from "./spChild";

const ROOT = path.resolve(__dirname, "../../..");
const CHILD = path.join(__dirname, "spChild.ts");

/** The time scale of the database job (1/10), or the nightly job's (1). */
export const TIME_SCALE = Number(process.env.CASE_PROCESSING_TIME_SCALE ?? "0.1");
/** Scales a real duration of the design to this run. */
export const scaled = (ms: number) => Math.round(ms * TIME_SCALE);

/** The stub calls a process makes. */
export type CallName =
  | "preparationStatus"
  | "progress"
  | "cancel"
  | "storeConsentedRecord"
  | "delete:document-intake"
  | "delete:bill-analysis"
  | "delete:case-processing"
  | "delete:findings-report"
  | "delete:feedback-insights"
  | "afterResolve";

/** One call as this process saw it. */
export interface CallRecord {
  readonly process: string;
  readonly name: CallName;
  readonly sessionId?: SessionId;
  readonly at: number;
  /** True once the answer was applied and sent to a live process. */
  answered: boolean;
  /** True when the answer was a success. */
  succeeded: boolean;
  endedAt?: number;
}

/** A call held at a named point until the test lets it go. */
export interface Pause {
  readonly reached: Promise<CallRecord>;
  release(): void;
}

interface PauseEntry {
  readonly name: CallName;
  readonly match?: (record: CallRecord) => boolean;
  readonly reach: (record: CallRecord) => void;
  readonly released: Promise<void>;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The synthetic other units, as every process sees them. */
export class StubWorld {
  readonly calls: CallRecord[] = [];
  /** Consented records stored per session (applied calls only). */
  readonly records = new Map<SessionId, number>();
  /** Fails a call: once per list entry, or always for a single code. */
  readonly failing = new Map<CallName, ErrorCode | ErrorCode[]>();
  /** Fails a call chosen by session; checked before `failing`. */
  failWhen?: (name: CallName, sessionId: SessionId | undefined) => ErrorCode | undefined;
  /** The reason a failed call carries (the marker test hands markers back here, Step 53). */
  failReason?: (name: CallName, sessionId: SessionId | undefined) => string;
  readonly hang = new Set<CallName>();
  readonly delayMs: Partial<Record<CallName, number>> = {};
  /** Called when a call arrives, before any pause or delay (a test can act at that moment). */
  onCall?: (record: CallRecord) => void;
  /** Called once an answer was sent to a live process (a test can kill it right after). */
  afterSend?: (child: SpProcess, record: CallRecord) => void;
  private pauses: PauseEntry[] = [];

  reset(): void {
    this.failing.clear();
    this.hang.clear();
    for (const key of Object.keys(this.delayMs)) delete this.delayMs[key as CallName];
    delete this.failWhen;
    delete this.failReason;
    delete this.onCall;
    delete this.afterSend;
    this.pauses = [];
  }

  /** Holds the next matching call at `name` until released. */
  pause(name: CallName, match?: (record: CallRecord) => boolean): Pause {
    let reach!: (record: CallRecord) => void;
    let release!: () => void;
    const reached = new Promise<CallRecord>((resolve) => (reach = resolve));
    const released = new Promise<void>((resolve) => (release = resolve));
    this.pauses.push({ name, ...(match ? { match } : {}), reach, released });
    return { reached, release };
  }

  /** The calls of one name, optionally of one session and one process. */
  callsOf(name: CallName, sessionId?: SessionId, process?: string): CallRecord[] {
    return this.calls.filter(
      (c) =>
        c.name === name &&
        (sessionId === undefined || c.sessionId === sessionId) &&
        (process === undefined || c.process === process),
    );
  }

  /** Answers one call; no result means no answer goes back (hung, or the process died). */
  async handle(
    child: SpProcess,
    name: CallName,
    input: Record<string, unknown>,
  ): Promise<{ record: CallRecord; result?: Result<unknown> }> {
    const sessionId = input.sessionId as SessionId | undefined;
    const record: CallRecord = {
      process: child.label,
      name,
      ...(sessionId ? { sessionId } : {}),
      at: Date.now(),
      answered: false,
      succeeded: false,
    };
    this.calls.push(record);
    this.onCall?.(record);
    const index = this.pauses.findIndex((p) => p.name === name && (!p.match || p.match(record)));
    if (index >= 0) {
      const [entry] = this.pauses.splice(index, 1);
      entry!.reach(record);
      await entry!.released;
    }
    const delay = this.delayMs[name];
    if (delay) await wait(delay);
    if (this.hang.has(name)) return { record };
    // A killed process's held call never reached the stub unit: nothing is applied.
    if (!child.alive()) return { record };
    const code = this.failWhen?.(name, sessionId) ?? this.nextFailure(name);
    record.answered = true;
    record.endedAt = Date.now();
    if (code) {
      return {
        record,
        result: fail(code, this.failReason?.(name, sessionId) ?? "synthetic failure"),
      };
    }
    const result = this.apply(name, sessionId);
    record.succeeded = result.ok;
    return { record, result };
  }

  private nextFailure(name: CallName): ErrorCode | undefined {
    const failing = this.failing.get(name);
    if (!failing) return undefined;
    return Array.isArray(failing) ? failing.shift() : failing;
  }

  private apply(name: CallName, sessionId: SessionId | undefined): Result<unknown> {
    switch (name) {
      case "preparationStatus":
        return ok({ preparing: false });
      case "progress":
        return ok({
          jobState: "completed",
          steps: [],
          reportReady: true,
          tooLong: false,
          firstLookReady: true,
          failedPages: 0,
        });
      case "cancel":
      case "afterResolve":
        return okVoid();
      case "storeConsentedRecord": {
        // feedback-insights' closed marker: once its deletion ran, a record write is refused.
        const closed = this.calls.some(
          (c) => c.name === "delete:feedback-insights" && c.sessionId === sessionId && c.succeeded,
        );
        if (closed) return fail("SESSION_INVALID", "synthetic closed marker");
        if (sessionId) this.records.set(sessionId, (this.records.get(sessionId) ?? 0) + 1);
        return ok({ stored: true });
      }
      default:
        return ok({ deleted: true });
    }
  }
}

/** A JSON log line of a process. */
export type LogLine = Record<string, unknown> & { event?: string };

/** One child process. */
export class SpProcess {
  readonly logs: LogLine[] = [];
  readonly stderr: string[] = [];
  readonly reports: ReportSummary[] = [];
  readonly exited: Promise<number | null>;
  readonly ready: Promise<void>;
  private exitCode: number | null | undefined;
  private drainedFlag = false;
  private sequence = 0;
  private readonly results = new Map<number, (value: unknown) => void>();

  constructor(
    readonly label: string,
    private readonly child: ChildProcess,
    world: StubWorld,
  ) {
    this.exited = new Promise((resolve) =>
      child.once("exit", (code) => {
        this.exitCode = code;
        resolve(code);
      }),
    );
    let buffer = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      let at = buffer.indexOf("\n");
      while (at >= 0) {
        const line = buffer.slice(0, at);
        buffer = buffer.slice(at + 1);
        try {
          this.logs.push(JSON.parse(line) as LogLine);
        } catch {
          this.logs.push({ msg: line });
        }
        at = buffer.indexOf("\n");
      }
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      this.stderr.push(chunk.toString("utf8"));
      if (this.stderr.length > 50) this.stderr.shift();
    });
    this.ready = new Promise((resolve, reject) => {
      child.on("message", (message: SpChildMessage) => {
        if (message.t === "ready") resolve();
        else if (message.t === "drained") this.drainedFlag = true;
        else if (message.t === "report") this.reports.push(message.report);
        else if (message.t === "result") {
          const done = this.results.get(message.id);
          this.results.delete(message.id);
          done?.(message.value);
        } else if (message.t === "call") {
          void world
            .handle(this, message.name as CallName, message.input as Record<string, unknown>)
            .then(({ record, result }) => {
              if (result !== undefined && this.alive()) {
                this.child.send({ t: "answer", id: message.id, result });
                world.afterSend?.(this, record);
              }
            });
        }
      });
      void this.exited.then(() =>
        reject(new Error(`${label} exited before it was ready: ${this.stderr.join("")}`)),
      );
    });
  }

  alive(): boolean {
    return this.exitCode === undefined && this.child.connected;
  }

  get drained(): boolean {
    return this.drainedFlag;
  }

  /** Runs one command in the process and answers its value. */
  command<T = unknown>(name: string, ...args: unknown[]): Promise<T> {
    this.sequence += 1;
    const id = this.sequence;
    return new Promise((resolve, reject) => {
      this.results.set(id, (value) => {
        const thrown = (value as { thrown?: string } | undefined)?.thrown;
        if (thrown) reject(new Error(`${this.label} ${name}: ${thrown}`));
        else resolve(value as T);
      });
      this.child.send({ t: "cmd", id, name, args });
      void this.exited.then(() => reject(new Error(`${this.label} exited during ${name}`)));
    });
  }

  /** The log lines of one event. */
  events(name: string): LogLine[] {
    return this.logs.filter((line) => line.event === name);
  }

  /** Kills the process at once, as a crashed host would. */
  async kill(): Promise<void> {
    if (this.exitCode !== undefined) return;
    this.child.kill("SIGKILL");
    await this.exited;
  }

  /** The host's stop signal; resolves with the exit code once the run in flight ended. */
  async stop(): Promise<number | null> {
    if (this.exitCode !== undefined) return this.exitCode;
    this.child.kill("SIGTERM");
    return this.exited;
  }
}

/** Polls until `check` answers true; fails the test after `timeoutMs`. */
export async function waitFor(
  what: string,
  check: () => boolean | Promise<boolean>,
  timeoutMs: number,
  pollMs = 50,
): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (await check()) return;
    await wait(pollMs);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** Options of one process. */
export interface ProcessOptions {
  /** Signs feedback-insights' owner role in, so its deletion is real (Step 40). */
  readonly realFeedbackInsights?: boolean;
}

/** What one session row holds, as the administrator reads it. */
export interface SessionRowState {
  readonly state: "ACTIVE" | "ENDING" | "ENDED";
  readonly reason?: string;
  readonly discardRequested?: boolean;
  readonly claimHeld?: boolean;
  readonly nextAttemptAt?: number;
  readonly jobCancelled?: boolean;
  readonly cancelAttempts?: number;
  readonly recordStep?: string;
  readonly recordAttempts?: number;
  readonly ownersConfirmed?: readonly string[];
}

/** The harness of one test file. */
export async function createProcessHarness() {
  const db: SpTestDatabase = await createSpTestDatabase();
  let cp: CpTestDatabase | undefined;
  const world = new StubWorld();
  const processes: SpProcess[] = [];
  const admin = db.admin();
  const urls = {
    app: await db.urlFor("session_privacy_app"),
    worker: await db.urlFor("session_privacy_worker"),
    fiApp: await db.urlFor("session_feedback_insights_app"),
    fiWorker: await db.urlFor("session_feedback_insights_worker"),
  };

  async function spawn(
    role: "app" | "worker",
    label: string,
    options: ProcessOptions & { runLock?: boolean } = {},
  ): Promise<SpProcess> {
    let runLockUrl: string | undefined;
    if (options.runLock) {
      cp ??= await createCpTestDatabase();
      runLockUrl = await cp.urlFor("cp_job");
    }
    const spec: SpChildSpec = {
      role,
      label,
      sessionUrl: role === "app" ? urls.app : urls.worker,
      ...(options.realFeedbackInsights
        ? { fiUrl: role === "app" ? urls.fiApp : urls.fiWorker }
        : {}),
      ...(runLockUrl ? { runLockUrl } : {}),
      timeScale: TIME_SCALE,
    };
    const child = fork(CHILD, [JSON.stringify(spec)], {
      cwd: ROOT,
      execArgv: [
        "--import",
        "tsx",
        "--conditions=react-server",
        "--import",
        "./scripts/lib/server-only-hook.mjs",
      ],
      env: {
        PATH: process.env.PATH,
        NODE_ENV: "test",
        APP_BUILD_PROFILE: "test",
        NEXT_TELEMETRY_DISABLED: "1",
        CASE_PROCESSING_TIME_SCALE: String(TIME_SCALE),
      },
      serialization: "advanced",
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    const made = new SpProcess(label, child, world);
    processes.push(made);
    await made.ready;
    return made;
  }

  const harness = {
    db,
    world,
    admin,
    processes,
    /** Starts the app process. */
    app: (label = "app", options: ProcessOptions = {}) => spawn("app", label, options),
    /** Starts a worker process; `runLock` gives it case-processing's PostgreSQL run lock. */
    worker: (label: string, options: ProcessOptions & { runLock?: boolean } = {}) =>
      spawn("worker", label, options),
    /** The session row as the administrator reads it. */
    async row(sessionId: SessionId): Promise<SessionRowState> {
      const { rows } = await admin.query(
        `SELECT state, ending_reason, discard_requested_at, ending_claim_until > now() AS held,
                next_attempt_at, job_cancelled, cancel_attempts, consented_record_step,
                consented_record_attempts, owners_confirmed
         FROM session_privacy.session WHERE session_id = $1`,
        [sessionId],
      );
      const r = rows[0] as Record<string, unknown> | undefined;
      if (!r) return { state: "ENDED" };
      return {
        state: r.state as "ACTIVE" | "ENDING",
        ...(r.ending_reason ? { reason: String(r.ending_reason) } : {}),
        discardRequested: r.discard_requested_at !== null,
        claimHeld: r.held === true,
        ...(r.next_attempt_at instanceof Date
          ? { nextAttemptAt: r.next_attempt_at.getTime() }
          : {}),
        jobCancelled: r.job_cancelled === true,
        cancelAttempts: Number(r.cancel_attempts ?? 0),
        ...(r.consented_record_step ? { recordStep: String(r.consented_record_step) } : {}),
        recordAttempts: Number(r.consented_record_attempts ?? 0),
        ownersConfirmed: (r.owners_confirmed as string[] | null) ?? [],
      };
    },
    /** An owner's attempt count in the session's ending. */
    async ownerAttempts(sessionId: SessionId, owner: string): Promise<number> {
      const { rows } = await admin.query(
        "SELECT attempts FROM session_privacy.owner_attempt WHERE session_id = $1 AND owner = $2",
        [sessionId, owner],
      );
      return Number(rows[0]?.attempts ?? 0);
    },
    /** Kills every process still running (between tests) and clears the world's script. */
    async killAll() {
      await Promise.all(processes.map((p) => p.kill()));
      world.reset();
    },
    async close() {
      await Promise.all(processes.map((p) => p.kill()));
      await db.drop();
      await cp?.drop();
    },
  };
  return harness;
}

export type ProcessHarness = Awaited<ReturnType<typeof createProcessHarness>>;

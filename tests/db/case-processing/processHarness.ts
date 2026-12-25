// The multi-process harness (code-generation Step 40; reliability-design section 10; security-design
// section 6). On a case-processing database of its own on the throwaway PostgreSQL server:
//   - the app side runs in this (the Jest) process: the C9 operations on the PostgreSQL store with
//     the `cp_operations` pool only, as the app process holds it;
//   - each worker is a separate Node process (workerChild.ts) forked through tsx, with the real
//     start-up checks and `startWorker` on both pools, at the 1/10 time scale;
//   - the other units are stubs in each worker that ask this process over IPC, so one synthetic
//     world answers every call. A test can pause a call at a named point (`pause`), make a call fail
//     or hang, kill a worker (`SIGKILL`) or drain it (`SIGTERM`), and take the store away from a
//     worker for a while through a TCP proxy (`outage`).
// A call held by a pause whose worker was killed meanwhile is never applied: document-intake never
// saw it. Every session, file and page is made up; no bill content exists anywhere here.
import { fork, type ChildProcess } from "node:child_process";
import { createServer, connect, type Server, type Socket } from "node:net";
import path from "node:path";
import type { ErrorCode, Result } from "@/contracts/types/errors";
import type {
  CheckRunId,
  DocumentId,
  FileId,
  JobId,
  PageId,
  SessionId,
} from "@/contracts/types/ids";
import type { PageToProcess } from "@/contracts/types/interfaces/units";
import { readProcessingSettings } from "@/contracts/server/config/processingConfig";
import { fail, ok, okVoid } from "@/contracts/server/errors/result";
import { newId } from "@/contracts/server/ids/newId";
import { STUB_RULE_SNAPSHOT } from "@/contracts/standins/stubSnapshot";
import { systemClock } from "@/units/case-processing/boundary";
import type { ProcessingJobRecord } from "@/units/case-processing/model/records";
import { cancel } from "@/units/case-processing/operations/cancel";
import type { OperationsContext } from "@/units/case-processing/operations/context";
import { deleteSessionData } from "@/units/case-processing/operations/deleteSessionData";
import { startJob } from "@/units/case-processing/operations/startJob";
import type { CpTestDatabase } from "./cpDbHarness";
import { createTestStore, type TestStore } from "./pgStoreHarness";
import type { ChildMessage, ChildSpec } from "./workerChild";

const ROOT = path.resolve(__dirname, "../../..");
const CHILD = path.join(__dirname, "workerChild.ts");

/** The 1/10 time scale of the database job (infrastructure-specification "Test time scale"). */
export const TIME_SCALE = 0.1;

/** The settings every process of the harness uses: the test profile at the 1/10 scale. */
export function harnessSettings(over: { maxConcurrentJobs?: number; drainSeconds?: number } = {}) {
  const settings = readProcessingSettings({
    profile: "test",
    timeScale: TIME_SCALE,
    ...(over.maxConcurrentJobs !== undefined ? { maxConcurrentJobs: over.maxConcurrentJobs } : {}),
    ...(over.drainSeconds !== undefined ? { drainSeconds: over.drainSeconds } : {}),
  });
  if (!settings.ok) throw new Error(settings.error.reason);
  return settings.value;
}

/** The stub calls a worker makes, plus a synthetic scheduled-job run. */
export type CallName =
  | "pagesToProcess"
  | "pageImage"
  | "readPage"
  | "recordReadResults"
  | "releaseOriginal"
  | "billModelInputs"
  | "buildBillModel"
  | "recordBillModelResults"
  | "runChecks"
  | "reportDetails"
  | "buildFindings"
  | "buildReport"
  | "pinSnapshot"
  | "snapshotAt"
  | "scheduled";

/** One call as this process saw it. */
export interface CallRecord {
  readonly worker: string;
  readonly name: CallName;
  readonly input: Record<string, unknown>;
  readonly at: number;
  /** True once the answer was applied and sent to a live worker. */
  answered: boolean;
  endedAt?: number;
}

/** A call held at a named point until the test lets it go. */
export interface Pause {
  /** Resolves with the held call once a worker reaches the point. */
  readonly reached: Promise<CallRecord>;
  release(): void;
}

interface PauseEntry {
  readonly name: CallName;
  readonly match?: (record: CallRecord) => boolean;
  readonly reach: (record: CallRecord) => void;
  readonly released: Promise<void>;
}

/** What a test can script; every part is optional and can change while the test runs. */
export interface WorldScript {
  /** Fails the call: once per entry in a list, or always for a single code. */
  fail: Map<CallName, ErrorCode | ErrorCode[]>;
  /** Fails a call chosen by its input; checked before `fail`. */
  failWhen?: (name: CallName, input: Record<string, unknown>) => ErrorCode | undefined;
  /** Delays a call, in real milliseconds. */
  delayMs: Partial<Record<CallName, number>>;
  /** Calls that never answer (a hung document-intake). */
  hang: Set<CallName>;
  /** The reason text of a scripted failure ("synthetic failure" when unset; the marker test). */
  reason?: string;
  /** Extra fields added to each `readPage` answer (the marker test puts a printed title here). */
  readExtra?: Record<string, unknown>;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The synthetic other units, as every process sees them. */
export class StubWorld {
  readonly pages = new Map<SessionId, PageToProcess[]>();
  readonly calls: CallRecord[] = [];
  /** Read states recorded per page, in order. */
  readonly recorded = new Map<PageId, string[]>();
  /** Applied `releaseOriginal` calls per file. */
  readonly released = new Map<FileId, number>();
  /** Answered `readPage` calls per page. */
  readonly reads = new Map<PageId, number>();
  /** Sessions deleted by the app side: document-intake answers SESSION_INVALID for them. */
  readonly deleted = new Set<SessionId>();
  readonly script: WorldScript = { fail: new Map(), delayMs: {}, hang: new Set() };
  /** Called once an answer was sent to a live worker (a test can kill it right after). */
  afterSend?: (worker: WorkerProcess, record: CallRecord) => void;
  private pauses: PauseEntry[] = [];

  /** A synthetic session with `files` files of `perFile` pages each. */
  addSession(files = 1, perFile = 3, source: PageToProcess["source"] = "pdf") {
    const sessionId = newId("SessionId") as SessionId;
    const pages: PageToProcess[] = [];
    const fileIds: FileId[] = [];
    for (let f = 0; f < files; f += 1) {
      const fileId = newId("FileId") as FileId;
      fileIds.push(fileId);
      const documentId = newId("DocumentId") as DocumentId;
      for (let p = 0; p < perFile; p += 1) {
        pages.push({
          fileId,
          pageId: newId("PageId") as PageId,
          pageNumber: p + 1,
          documentId,
          documentType: "final-bill",
          source,
        });
      }
    }
    this.pages.set(sessionId, pages);
    return { sessionId, fileIds, pages };
  }

  /** Clears the script, the hooks and any pause not reached (between tests). */
  reset(): void {
    this.script.fail.clear();
    this.script.delayMs = {};
    this.script.hang.clear();
    delete this.script.failWhen;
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

  /** The calls of one name (optionally of one session). */
  callsOf(name: CallName, sessionId?: SessionId): CallRecord[] {
    return this.calls.filter(
      (c) => c.name === name && (sessionId === undefined || c.input.sessionId === sessionId),
    );
  }

  /** The app side's own document-intake: the page list only, from this world. */
  localIntake(): NonNullable<OperationsContext["intake"]> {
    return {
      pagesToProcess: async (sessionId) =>
        this.deleted.has(sessionId)
          ? fail("SESSION_INVALID", "synthetic session deleted")
          : ok([...(this.pages.get(sessionId) ?? [])]),
    };
  }

  /** Answers one call of a worker; no result means no answer goes back (hung, or the worker died). */
  async handle(
    worker: WorkerProcess,
    name: CallName,
    input: Record<string, unknown>,
  ): Promise<{ record: CallRecord; result?: Result<unknown> }> {
    const record: CallRecord = {
      worker: worker.label,
      name,
      input,
      at: Date.now(),
      answered: false,
    };
    this.calls.push(record);
    const index = this.pauses.findIndex((p) => p.name === name && (!p.match || p.match(record)));
    if (index >= 0) {
      const [entry] = this.pauses.splice(index, 1);
      entry!.reach(record);
      await entry!.released;
    }
    const delay = this.script.delayMs[name];
    if (delay) await wait(delay);
    if (this.script.hang.has(name)) return { record };
    // A killed worker's held call never reached document-intake: nothing is applied.
    if (!worker.alive()) return { record };
    const failing = this.failureFor(name, input);
    const answer = failing
      ? fail(failing, this.script.reason ?? "synthetic failure")
      : this.apply(worker, name, input);
    record.answered = true;
    record.endedAt = Date.now();
    return { record, result: answer };
  }

  private failureFor(name: CallName, input: Record<string, unknown>): ErrorCode | undefined {
    const chosen = this.script.failWhen?.(name, input);
    if (chosen) return chosen;
    const failing = this.script.fail.get(name);
    if (!failing) return undefined;
    if (Array.isArray(failing)) return failing.shift();
    return failing;
  }

  private apply(worker: WorkerProcess, name: CallName, input: Record<string, unknown>) {
    const sessionId = input.sessionId as SessionId | undefined;
    const gone = sessionId !== undefined && this.deleted.has(sessionId);
    switch (name) {
      case "pagesToProcess":
        return gone
          ? fail("SESSION_INVALID", "deleted")
          : ok([...(this.pages.get(sessionId!) ?? [])]);
      case "pageImage":
        return gone ? fail("SESSION_INVALID", "deleted") : ok(new Uint8Array([1, 2, 3]));
      case "readPage": {
        const pageId = input.pageId as PageId;
        this.reads.set(pageId, (this.reads.get(pageId) ?? 0) + 1);
        return ok({
          extractionId: newId("ExtractionId"),
          pageId,
          state: "read",
          lineCount: 3,
          legibility: 0.9,
          pageOfPage: { current: input.pageNumber as number, total: 99 },
          contentFound: true,
          ...this.script.readExtra,
        });
      }
      case "recordReadResults": {
        if (gone) return fail("SESSION_INVALID", "deleted");
        const pageId = input.pageId as PageId;
        this.recorded.set(pageId, [...(this.recorded.get(pageId) ?? []), String(input.readState)]);
        return okVoid();
      }
      case "releaseOriginal": {
        const fileId = input.fileId as FileId;
        this.released.set(fileId, (this.released.get(fileId) ?? 0) + 1);
        return ok({ deleted: true as const });
      }
      case "billModelInputs":
        return gone ? fail("SESSION_INVALID", "deleted") : ok({ documents: [] });
      case "recordBillModelResults":
        return gone ? fail("SESSION_INVALID", "deleted") : okVoid();
      case "buildBillModel":
        return ok({
          caseId: newId("CaseId"),
          consistencyIssues: [],
          duplicatePages: [],
          summaryBillFileIds: [],
        });
      case "runChecks":
        return ok({
          checkRunId: newId("CheckRunId") as CheckRunId,
          purpose: "full",
          outcomes: [],
        });
      case "reportDetails":
        return ok({});
      case "buildFindings":
        return ok({ findingIds: [], revision: 1 });
      case "buildReport":
        return ok({ reportId: newId("ReportId"), revision: 1 });
      case "pinSnapshot":
        return ok({ snapshot: STUB_RULE_SNAPSHOT, usedFallback: false });
      case "snapshotAt":
        return ok({ ...STUB_RULE_SNAPSHOT, ruleLibraryVersion: input.ruleLibraryVersion });
      case "scheduled":
        void worker;
        return ok({ processed: 0 });
    }
  }
}

/** A JSON log line of a worker, as written by its logger. */
export type LogLine = Record<string, unknown> & { event?: string; msg?: string };

/** One worker process. */
export class WorkerProcess {
  readonly logs: LogLine[] = [];
  readonly stderr: string[] = [];
  readonly exited: Promise<number | null>;
  readonly started: Promise<"started" | ErrorCode>;
  private exitCode: number | null | undefined;
  private drainedFlag = false;

  constructor(
    readonly label: string,
    readonly workerId: string,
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
    this.started = new Promise((resolve) => {
      child.on("message", (message: ChildMessage) => {
        if (message.t === "started") resolve("started");
        else if (message.t === "refused") resolve(message.code);
        else if (message.t === "drained") this.drainedFlag = true;
        else if (message.t === "call") {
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
      void this.exited.then(() => resolve("INTERNAL"));
    });
  }

  alive(): boolean {
    return this.exitCode === undefined && this.child.connected;
  }

  get drained(): boolean {
    return this.drainedFlag;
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

  /** Sends the host's stop signal; resolves with the exit code once the drain ended. */
  async drain(): Promise<number | null> {
    if (this.exitCode !== undefined) return this.exitCode;
    this.child.kill("SIGTERM");
    return this.exited;
  }
}

/** A TCP proxy in front of PostgreSQL that can drop every connection for a while. */
export class StoreProxy {
  private readonly sockets = new Set<Socket>();
  private downUntil = 0;
  private constructor(
    private readonly server: Server,
    readonly port: number,
  ) {}

  static async start(target: { host: string; port: number }): Promise<StoreProxy> {
    // Set once listening; a connection before that is refused.
    const ref: { proxy?: StoreProxy } = {};
    const server = createServer((client) => {
      const proxy = ref.proxy;
      if (!proxy || Date.now() < proxy.downUntil) {
        client.destroy();
        return;
      }
      const upstream = connect(target.port, target.host);
      proxy.sockets.add(client);
      proxy.sockets.add(upstream);
      const close = () => {
        client.destroy();
        upstream.destroy();
        proxy.sockets.delete(client);
        proxy.sockets.delete(upstream);
      };
      client.on("error", close).on("close", close);
      upstream.on("error", close).on("close", close);
      client.pipe(upstream).pipe(client);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("no proxy port");
    ref.proxy = new StoreProxy(server, address.port);
    return ref.proxy;
  }

  /** The store stops answering for `ms`: every open connection is cut and new ones are refused. */
  outage(ms: number): void {
    this.downUntil = Date.now() + ms;
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear();
  }

  async close(): Promise<void> {
    for (const socket of this.sockets) socket.destroy();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

/** Options of one worker process. */
export interface WorkerOptions {
  readonly scheduled?: ChildSpec["scheduled"];
  /** Connects through the store proxy, so `proxy.outage` reaches it. */
  readonly viaProxy?: boolean;
  readonly maxConcurrentJobs?: number;
  readonly drainSeconds?: number;
  readonly release?: string;
  /** The worker's temporary folder (TMPDIR); the system's when unset. */
  readonly tmpDir?: string;
}

/** Polls until `check` answers true; fails the test after `timeoutMs`. */
export async function waitFor(
  what: string,
  check: () => boolean | Promise<boolean>,
  timeoutMs: number,
  pollMs = 100,
): Promise<void> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    if (await check()) return;
    await wait(pollMs);
  }
  throw new Error(`timed out waiting for ${what}`);
}

/** The harness of one test file. */
export async function createProcessHarness(db: CpTestDatabase) {
  const world = new StubWorld();
  const app: TestStore = await createTestStore(db, { job: false });
  const settings = harnessSettings();
  const operations: OperationsContext = {
    store: app.store,
    clock: systemClock,
    settings,
    intake: world.localIntake(),
  };
  // The two worker logins' connection strings, made once (workers may start side by side).
  const urls = { operations: await db.urlFor("cp_operations"), job: await db.urlFor("cp_job") };
  const workers: WorkerProcess[] = [];
  // One administrator pool for the test's own reads and set-ups (dropped with the database).
  const admin = db.admin();
  let proxy: StoreProxy | undefined;
  let counter = 0;

  async function proxied(url: string): Promise<string> {
    const target = new URL(url);
    proxy ??= await StoreProxy.start({ host: target.hostname, port: Number(target.port || 5432) });
    target.hostname = "127.0.0.1";
    target.port = String(proxy.port);
    return target.toString();
  }

  const harness = {
    world,
    settings,
    operations,
    app,
    admin,
    workers,
    get proxy() {
      return proxy;
    },
    /** Forks a worker process and waits until it started or was refused. */
    async startWorker(label?: string, options: WorkerOptions = {}): Promise<WorkerProcess> {
      counter += 1;
      const name = label ?? `w${counter}`;
      const workerId = `w-${newId("JobId").slice("job_".length)}`;
      let opsUrl = urls.operations;
      let jobUrl = urls.job;
      if (options.viaProxy) {
        opsUrl = await proxied(opsUrl);
        jobUrl = await proxied(jobUrl);
      }
      const spec: ChildSpec = {
        workerId,
        release: options.release ?? "v0.0.1-test",
        scheduled: options.scheduled ?? [],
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
          CASE_PROCESSING_PROCESS: "worker",
          CASE_PROCESSING_TIME_SCALE: String(TIME_SCALE),
          CASE_PROCESSING_OPERATIONS_DATABASE_URL: opsUrl,
          CASE_PROCESSING_JOB_DATABASE_URL: jobUrl,
          ...(options.maxConcurrentJobs !== undefined
            ? { CASE_PROCESSING_MAX_CONCURRENT_JOBS: String(options.maxConcurrentJobs) }
            : {}),
          ...(options.drainSeconds !== undefined
            ? { CASE_PROCESSING_DRAIN_SECONDS: String(options.drainSeconds) }
            : {}),
          ...(options.tmpDir !== undefined ? { TMPDIR: options.tmpDir } : {}),
        },
        serialization: "advanced",
        stdio: ["ignore", "pipe", "pipe", "ipc"],
      });
      const worker = new WorkerProcess(name, workerId, child, world);
      workers.push(worker);
      await worker.started;
      return worker;
    },
    /** Starts a job through the app-side operations, as the route would. */
    async start(sessionId: SessionId, from: "read" | "bill-model" | "checks" = "read") {
      const started = await startJob(operations, { sessionId, from });
      if (!started.ok) throw new Error(`startJob failed: ${started.error.code}`);
      return started.value.jobId;
    },
    cancel: (sessionId: SessionId) => cancel(operations, sessionId),
    /** Deletes the session's processing records, then marks it deleted in the stub units. */
    async deleteSession(sessionId: SessionId) {
      world.deleted.add(sessionId);
      return deleteSessionData(operations, sessionId);
    },
    /** The session's jobs as stored. */
    async jobs(sessionId: SessionId): Promise<ProcessingJobRecord[]> {
      const view = await app.store.readSession(sessionId);
      if (!view.ok) throw new Error(`readSession failed: ${view.error.code}`);
      return [...view.value.jobs];
    },
    async job(sessionId: SessionId, jobId: JobId): Promise<ProcessingJobRecord> {
      const found = (await harness.jobs(sessionId)).find((j) => j.jobId === jobId);
      if (!found) throw new Error("no such job");
      return found;
    },
    /** Waits until the job is in one of the final states. */
    async settled(sessionId: SessionId, jobId: JobId, timeoutMs = 60_000) {
      await waitFor(
        "the job to end",
        async () =>
          ["completed", "failed", "timed-out", "cancelled"].includes(
            (await harness.job(sessionId, jobId)).state,
          ),
        timeoutMs,
        200,
      );
      return harness.job(sessionId, jobId);
    },
    /** The latest worker process of a label (labels are reused from test to test). */
    worker(label: string): WorkerProcess {
      const found = workers.findLast((w) => w.label === label);
      if (!found) throw new Error(`no worker ${label}`);
      return found;
    },
    /** Kills every worker still running (between tests). */
    async killAll() {
      await Promise.all(workers.map((w) => w.kill()));
    },
    /** Counts the session's rows in the job and session tables, as the administrator. */
    async rowsOf(sessionId: SessionId) {
      const jobs = await admin.query(
        "SELECT count(*)::int AS n FROM case_processing.processing_job WHERE session_id = $1",
        [sessionId],
      );
      const sessions = await admin.query(
        "SELECT count(*)::int AS n FROM case_processing.session_processing WHERE session_id = $1",
        [sessionId],
      );
      return { jobs: Number(jobs.rows[0].n), sessions: Number(sessions.rows[0].n) };
    },
    /** Kills every worker still running and closes the app pool and the proxy. */
    async close() {
      await Promise.all(workers.map((w) => w.kill()));
      await app.end();
      await proxy?.close();
    },
  };
  return harness;
}

export type ProcessHarness = Awaited<ReturnType<typeof createProcessHarness>>;

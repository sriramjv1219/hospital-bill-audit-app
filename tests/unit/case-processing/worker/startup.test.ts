// case-processing code-generation Step 39: the worker's start-up (functional-spec.md W11; BR7.1 to
// BR7.3; NFR3.2, NFR7.7, NFR7.9, NFR21.1) and its scheduled-job registrations. Each refusal names
// the variable, never its value. Credentials here are made-up strings for a server that does not
// exist; nothing connects. Synthetic jobs only.
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ok } from "@/contracts/server/errors/result";
import { InMemoryRunLock } from "@/contracts/server/jobs/runLock";
import { JobRunner } from "@/contracts/server/jobs/scheduledJobs";
import type { ScheduledJob } from "@/contracts/types/interfaces/c6";
import { resetContainer } from "@/contracts/standins/container";
import { ProcessingWorker } from "@/units/case-processing/worker/processingWorker";
import {
  compositionComplete,
  registerScheduledJobs,
} from "@/units/case-processing/worker/registrations";
import {
  checkWorkerStartup,
  defaultCompositionLoader,
  newWorkerId,
  startWorkerFromEnv,
} from "@/units/case-processing/worker/startup";
import { executorHarness } from "../executor/harness";
import { captureLogs } from "./workerHarness";

let logs: ReturnType<typeof captureLogs>;
beforeEach(() => {
  logs = captureLogs();
});
afterEach(() => logs.stop());

// Made-up connection strings: no such server, never connected to in these tests.
const OPS = "postgresql://cp_operations:x@db.invalid:5432/hbc?sslmode=verify-full";
const JOB = "postgresql://cp_job:x@db.invalid:5432/hbc?sslmode=verify-full";
const BASE = {
  APP_BUILD_PROFILE: "test",
  NEXT_TELEMETRY_DISABLED: "1",
  CASE_PROCESSING_PROCESS: "worker",
  CASE_PROCESSING_OPERATIONS_DATABASE_URL: OPS,
  CASE_PROCESSING_JOB_DATABASE_URL: JOB,
} as const;

function refusal(env: Record<string, string | undefined>): string {
  const checked = checkWorkerStartup(env);
  if (checked.ok) throw new Error("expected a refusal");
  return checked.error.reason;
}

function job(name: string, intervalSeconds = 60): ScheduledJob {
  return { name, schedule: "every minute", intervalSeconds, run: async () => ok({ processed: 0 }) };
}

describe("the worker's start-up checks", () => {
  it("accepts the worker with both credentials in every profile but launch without production", () => {
    for (const profile of ["test", "skeleton", "reader-test"]) {
      expect(checkWorkerStartup({ ...BASE, APP_BUILD_PROFILE: profile }).ok).toBe(true);
    }
    expect(
      checkWorkerStartup({ ...BASE, APP_BUILD_PROFILE: "launch", NODE_ENV: "production" }).ok,
    ).toBe(true);
  });

  it("refuses launch without NODE_ENV=production", () => {
    expect(refusal({ ...BASE, APP_BUILD_PROFILE: "launch" })).toMatch(/NODE_ENV/);
  });

  it("refuses an unknown profile", () => {
    expect(refusal({ ...BASE, APP_BUILD_PROFILE: "staging" })).toMatch(/APP_BUILD_PROFILE/);
  });

  it("refuses without NEXT_TELEMETRY_DISABLED=1 (NFR21.1)", () => {
    expect(refusal({ ...BASE, NEXT_TELEMETRY_DISABLED: undefined })).toMatch(/NEXT_TELEMETRY/);
    expect(refusal({ ...BASE, NEXT_TELEMETRY_DISABLED: "0" })).toMatch(/NEXT_TELEMETRY/);
  });

  it("refuses the app process kind and a missing process kind", () => {
    expect(refusal({ ...BASE, CASE_PROCESSING_PROCESS: undefined })).toMatch(
      /must be worker|not needed by the app/,
    );
    expect(refusal({ ...BASE, CASE_PROCESSING_PROCESS: "batch" })).toMatch(
      /CASE_PROCESSING_PROCESS/,
    );
  });

  it("refuses a worker without either of its credentials", () => {
    expect(refusal({ ...BASE, CASE_PROCESSING_OPERATIONS_DATABASE_URL: undefined })).toMatch(
      /CASE_PROCESSING_OPERATIONS_DATABASE_URL/,
    );
    expect(refusal({ ...BASE, CASE_PROCESSING_JOB_DATABASE_URL: undefined })).toMatch(
      /CASE_PROCESSING_JOB_DATABASE_URL/,
    );
  });

  it("refuses the migration credential in the running worker", () => {
    expect(refusal({ ...BASE, CASE_PROCESSING_MIGRATION_DATABASE_URL: OPS })).toMatch(
      /CASE_PROCESSING_MIGRATION_DATABASE_URL/,
    );
  });

  it("refuses each worker setting outside its range", () => {
    for (const [name, bad] of [
      ["CASE_PROCESSING_MAX_CONCURRENT_JOBS", "5"],
      ["CASE_PROCESSING_WORKER_COUNT", "0"],
      ["CASE_PROCESSING_DRAIN_SECONDS", "49"],
      ["CASE_PROCESSING_QUEUE_AGE_ALERT_SECONDS", "301"],
    ] as const) {
      expect(refusal({ ...BASE, [name]: bad })).toMatch(/must be a whole number/);
    }
  });

  it("refuses a time scale other than 1 outside the test profile", () => {
    expect(checkWorkerStartup({ ...BASE, CASE_PROCESSING_TIME_SCALE: "0.1" }).ok).toBe(true);
    expect(
      refusal({ ...BASE, APP_BUILD_PROFILE: "skeleton", CASE_PROCESSING_TIME_SCALE: "0.1" }),
    ).toMatch(/time scale/);
  });

  it("refuses a bad release tag and a bad health port, and never echoes a value", () => {
    const reason = refusal({ ...BASE, CASE_PROCESSING_RELEASE: "v1 secret/../x" });
    expect(reason).toMatch(/CASE_PROCESSING_RELEASE/);
    expect(reason).not.toMatch(/secret/);
    expect(refusal({ ...BASE, CASE_PROCESSING_HEALTH_PORT: "80" })).toMatch(/HEALTH_PORT/);
  });

  it("refuses a connection without verified TLS before any connection is made", async () => {
    const started = await startWorkerFromEnv(
      { ...BASE, CASE_PROCESSING_OPERATIONS_DATABASE_URL: OPS.replace("verify-full", "disable") },
      async () => ok({ units: executorHarness().units, scheduledJobs: async () => ok([]) }),
    );
    expect(started).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    expect(logs.lines.some((l) => l.includes("db.invalid"))).toBe(false);
  });

  it("makes an opaque worker ID: no host name or address", () => {
    const id = newWorkerId();
    expect(id).toMatch(/^w-[A-Za-z0-9_-]{22}$/);
    expect(id).not.toContain(os.hostname());
    expect(newWorkerId()).not.toBe(id);
  });
});

describe("the composition and the registrations (W11 step 1; BR7.1, BR7.2)", () => {
  it("launch has no composition until hosting is decided: the start is refused", async () => {
    const loaded = await defaultCompositionLoader("launch");
    expect(loaded).toMatchObject({ ok: false, error: { code: "SERVICE_UNAVAILABLE" } });
  });

  it("the stand-in profiles take the container's units and every scheduled job", async () => {
    const saved = { ...process.env };
    const root = await mkdtemp(path.join(os.tmpdir(), "hbc-cp-composition-"));
    try {
      process.env.APP_BUILD_PROFILE = "skeleton";
      process.env.SKELETON_TMP_DIR = root;
      const loaded = await defaultCompositionLoader("skeleton");
      if (!loaded.ok) throw new Error(loaded.error.reason);
      expect(compositionComplete(loaded.value).ok).toBe(true);
      const jobs = await loaded.value.scheduledJobs();
      const names = jobs.ok ? jobs.value.map((j) => j.name) : [];
      // session-privacy's idle sweep joins again with its Step 33 (Group 3); until then it is
      // registered nowhere (session-privacy README, "Interim without the sweep").
      expect(names).toEqual(expect.arrayContaining(["document-intake-sweep"]));
      expect(names).not.toContain("session-idle-sweep");
      await loaded.value.close?.();
    } finally {
      process.env = { ...saved };
      resetContainer();
      await rm(root, { recursive: true, force: true });
    }
  });

  it("registers every job and writes their run-lock rows", async () => {
    const runner = new JobRunner();
    const ensured: string[][] = [];
    const answer = await registerScheduledJobs(
      runner,
      {
        scheduledJobs: async () =>
          ok([job("session-idle-sweep"), job("access-log-retention", 3600)]),
      },
      {
        ensureRows: async (names) => {
          ensured.push([...names]);
          return ok(undefined);
        },
      },
    );
    expect(answer).toEqual({ ok: true, value: ["session-idle-sweep", "access-log-retention"] });
    expect(ensured).toEqual([["session-idle-sweep", "access-log-retention"]]);
    expect(logs.events("alert.case-processing.registration-failed")).toHaveLength(0);
  });

  it("a job with an interval under 60 s stops the start with the registration alert", async () => {
    const answer = await registerScheduledJobs(new JobRunner(), {
      scheduledJobs: async () => ok([job("session-idle-sweep"), job("too-fast", 30)]),
    });
    expect(answer.ok).toBe(false);
    expect(logs.events("alert.case-processing.registration-failed")).toHaveLength(1);
  });

  it("a repeated name stops the start with the registration alert", async () => {
    const answer = await registerScheduledJobs(new JobRunner(), {
      scheduledJobs: async () => ok([job("session-idle-sweep"), job("session-idle-sweep")]),
    });
    expect(answer.ok).toBe(false);
    const alert = JSON.parse(logs.events("alert.case-processing.registration-failed")[0]!);
    expect(alert.step).toBe("session-idle-sweep");
  });

  it("jobs that cannot be built, or rows that cannot be written, stop the start too", async () => {
    expect(
      (
        await registerScheduledJobs(new JobRunner(), {
          scheduledJobs: async () => ({
            ok: false,
            error: { code: "STORE_UNAVAILABLE", reason: "x" },
          }),
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await registerScheduledJobs(new JobRunner(), {
          scheduledJobs: async () => {
            throw new Error("synthetic");
          },
        })
      ).ok,
    ).toBe(false);
    expect(
      (
        await registerScheduledJobs(
          new JobRunner(),
          { scheduledJobs: async () => ok([job("session-idle-sweep")]) },
          {
            ensureRows: async () => ({
              ok: false,
              error: { code: "STORE_UNAVAILABLE", reason: "x" },
            }),
          },
        )
      ).ok,
    ).toBe(false);
    expect(logs.events("alert.case-processing.registration-failed")).toHaveLength(3);
  });

  it("a failed registration starts nothing: no heartbeat row and no claim", async () => {
    const h = executorHarness();
    await h.start("bill-model");
    const worker = new ProcessingWorker({
      store: h.store,
      rows: h.store,
      lock: new InMemoryRunLock(),
      settings: h.settings,
      composition: { units: h.units, scheduledJobs: async () => ok([job("x", 10)]) },
      workerId: "w-fail",
      release: "v",
    });
    expect((await worker.start()).ok).toBe(false);
    expect(await h.store.liveWorkers(60_000)).toEqual({ ok: true, value: 0 });
    expect((await h.session()).jobs[0]!.state).toBe("queued");
  });

  it("an incomplete composition is refused", () => {
    const units = executorHarness().units;
    expect(
      compositionComplete({
        units: { ...units, findings: undefined as never },
        scheduledJobs: async () => ok([]),
      }).ok,
    ).toBe(false);
  });
});

describe("the entry point (W11; NFR3.2)", () => {
  it("exits non-zero on a refused start, logging the code only", () => {
    const result = spawnSync(
      process.execPath,
      [
        "node_modules/tsx/dist/cli.mjs",
        "--conditions=react-server",
        "--import",
        "./scripts/lib/server-only-hook.mjs",
        "units/case-processing/worker/main.ts",
      ],
      {
        cwd: process.cwd(),
        env: {
          PATH: process.env.PATH,
          NODE_ENV: "test",
          ...BASE,
          CASE_PROCESSING_JOB_DATABASE_URL: "",
        },
        encoding: "utf8",
        timeout: 60_000,
      },
    );
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('"code":"VALIDATION_FAILED"');
    expect(result.stdout + result.stderr).not.toContain("cp_operations:x");
  }, 90_000);
});

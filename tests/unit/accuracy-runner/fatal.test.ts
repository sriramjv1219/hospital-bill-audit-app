// The top-level handlers (security-design.md section 8; NFR8.1; architecture review R-03). An
// uncaught exception or an unhandled rejection outside any awaited chain (a timer, a stream) logs
// only `accuracy.run.failed` with `internal-error` and the run ID, then exits 1. A made-up canary in
// the error's message must never be printed, and neither may a stack trace. The real entry points
// (the runner's `start.ts` and the launcher's `main.ts`) are run as child processes with a preloaded
// failure. Synthetic values only; nothing reads a bill.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { setLogDestination } from "@/contracts/server/log/logger";
import { installFatalHandlers, type FatalTarget } from "@/units/accuracy-runner/shared/fatal";

jest.setTimeout(120_000);

const REPO = path.resolve(__dirname, "../../..");
const CANARY = "SYNTHETIC-CANARY-R03-7f3c";
const PRELOAD = path.join(REPO, "tests/fixtures/synthetic/accuracy-runner/fatal-canary.mjs");
const RUN_ID = "arn_SyntheticFatalRun0001";

function fakeTarget() {
  const listeners = new Map<string, () => void>();
  const exits: number[] = [];
  const target: FatalTarget = {
    on: (event, listener) => listeners.set(event, listener),
    exit: (code) => void exits.push(code),
  };
  return { target, listeners, exits };
}

describe("installFatalHandlers", () => {
  let lines: string[];
  beforeEach(() => {
    lines = [];
    setLogDestination({ write: (line: string) => void lines.push(line) } as never);
  });
  afterEach(() => setLogDestination(undefined));

  it("registers both handlers; each logs internal-error with the run ID once and exits 1", () => {
    const { target, listeners, exits } = fakeTarget();
    const setRunId = installFatalHandlers(target);
    expect([...listeners.keys()].sort()).toEqual(["uncaughtException", "unhandledRejection"]);
    setRunId(RUN_ID);
    listeners.get("unhandledRejection")!();
    listeners.get("uncaughtException")!();
    expect(exits).toEqual([1]);
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0])).toMatchObject({
      event: "accuracy.run.failed",
      runId: RUN_ID,
      reasonCode: "internal-error",
    });
  });

  it("logs no run ID before one is known", () => {
    const { target, listeners, exits } = fakeTarget();
    installFatalHandlers(target);
    listeners.get("uncaughtException")!();
    expect(exits).toEqual([1]);
    const line = JSON.parse(lines[0]);
    expect(line).toMatchObject({ reasonCode: "internal-error" });
    expect(line.runId).toBeUndefined();
  });
});

/** Runs an entry point with the preloaded failure; answers its exit code and everything it printed. */
function runEntry(entry: string, args: readonly string[], mode: string) {
  const run = spawnSync(
    path.join(REPO, "node_modules", ".bin", "tsx"),
    [
      "--conditions=react-server",
      "--import",
      "./scripts/lib/server-only-hook.mjs",
      "--import",
      PRELOAD,
      entry,
      ...args,
    ],
    {
      cwd: REPO,
      env: { ...process.env, FATAL_CANARY: CANARY, FATAL_CANARY_MODE: mode, NODE_ENV: "test" },
      encoding: "utf8",
      timeout: 60_000,
    },
  );
  return { status: run.status, printed: `${run.stdout}${run.stderr}` };
}

const COMMIT = "0".repeat(40);

describe.each(["timer", "stream", "rejection"])("an escaped %s failure", (mode) => {
  it("in the runner's container entry point prints internal-error and the run ID only", () => {
    const { status, printed } = runEntry(
      "units/accuracy-runner/runner/start.ts",
      ["--run-id", RUN_ID, "--commit", COMMIT, "--clean", "true"],
      mode,
    );
    expect(status).toBe(1);
    expect(printed).not.toContain(CANARY);
    expect(printed).not.toMatch(/\n\s+at /);
    const failed = printed
      .split("\n")
      .filter((l) => l.includes('"accuracy.run.failed"'))
      .map((l) => JSON.parse(l));
    expect(failed[0]).toMatchObject({ runId: RUN_ID, reasonCode: "internal-error" });
  });

  it("in the launcher prints internal-error only", () => {
    const { status, printed } = runEntry("units/accuracy-runner/launcher/main.ts", [], mode);
    expect(status).toBe(1);
    expect(printed).not.toContain(CANARY);
    expect(printed).not.toMatch(/\n\s+at /);
    expect(printed).toContain('"reasonCode":"internal-error"');
  });
});

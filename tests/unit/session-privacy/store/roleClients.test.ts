// Step 13 (completed at Step 16): each process's role client builds only its own role's pool from
// its own credential, and the unit's clock and wait. No database: a pool is built but never
// connects. Synthetic connection strings only; no credential.
import { realSleep, systemClock } from "@/units/session-privacy/boundary";
import { readSessionPrivacyConfig } from "@/units/session-privacy/config";
import { createAppSessionPool } from "@/units/session-privacy/store/pg/appClient";
import { createWorkerSessionPool } from "@/units/session-privacy/store/pg/workerClient";

const TLS_URL = "postgresql://synthetic-host.invalid:5432/sessions?sslmode=verify-full";
const PLAIN_URL = "postgresql://127.0.0.1:5432/sessions";

function config(kind: "app" | "worker" | "operator", url: string, profile: "launch" | "test") {
  const variable =
    kind === "app" ? "SESSION_PRIVACY_APP_DATABASE_URL" : "SESSION_PRIVACY_WORKER_DATABASE_URL";
  const read = readSessionPrivacyConfig({ [variable]: url }, profile, kind);
  if (!read.ok) throw new Error(read.error.reason);
  return read.value;
}

const ended: Array<{ end(): Promise<void> }> = [];
afterEach(async () => {
  await Promise.all(ended.splice(0).map((pool) => pool.end()));
});

describe("the app's session client", () => {
  it("builds the session_privacy_app pool from the app's own credential, over verified TLS", () => {
    const made = createAppSessionPool(config("app", TLS_URL, "launch"));
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    ended.push(made.value.pool);
    expect(made.value.role).toBe("session_privacy_app");
    expect(made.value.pool.options.max).toBe(5);
  });

  it("refuses the worker and operator configurations, and an app without a credential", () => {
    expect(createAppSessionPool(config("worker", TLS_URL, "launch"))).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_FAILED", reason: "not the app process" },
    });
    expect(createAppSessionPool(config("operator", TLS_URL, "launch"))).toMatchObject({
      ok: false,
    });
    const withoutUrl = readSessionPrivacyConfig({}, "test", "app");
    if (!withoutUrl.ok) throw new Error(withoutUrl.error.reason);
    expect(createAppSessionPool(withoutUrl.value)).toMatchObject({
      ok: false,
      error: { reason: "the app has no session credential" },
    });
  });

  it("allows a plain connection only when asked for in the test profile", () => {
    expect(
      createAppSessionPool(config("app", PLAIN_URL, "launch"), { allowPlainConnection: true }),
    ).toMatchObject({ ok: false, error: { code: "VALIDATION_FAILED" } });
    expect(createAppSessionPool(config("app", PLAIN_URL, "test"))).toMatchObject({ ok: false });
    const made = createAppSessionPool(config("app", PLAIN_URL, "test"), {
      allowPlainConnection: true,
    });
    expect(made.ok).toBe(true);
    if (made.ok) ended.push(made.value.pool);
  });
});

describe("the worker's session client", () => {
  it("builds the session_privacy_worker pool for the worker and the operator commands", () => {
    for (const kind of ["worker", "operator"] as const) {
      const made = createWorkerSessionPool(config(kind, TLS_URL, "launch"));
      expect(made.ok).toBe(true);
      if (!made.ok) continue;
      ended.push(made.value.pool);
      expect(made.value.role).toBe("session_privacy_worker");
      expect(made.value.pool.options.max).toBe(12);
    }
  });

  it("refuses the app's configuration, a worker without a credential and plain outside test", () => {
    expect(createWorkerSessionPool(config("app", TLS_URL, "launch"))).toMatchObject({
      ok: false,
      error: { reason: "not the worker process" },
    });
    const withoutUrl = readSessionPrivacyConfig({}, "test", "worker");
    if (!withoutUrl.ok) throw new Error(withoutUrl.error.reason);
    expect(createWorkerSessionPool(withoutUrl.value)).toMatchObject({
      ok: false,
      error: { reason: "the worker has no session credential" },
    });
    expect(
      createWorkerSessionPool(config("worker", PLAIN_URL, "launch"), {
        allowPlainConnection: true,
      }),
    ).toMatchObject({ ok: false });
    const made = createWorkerSessionPool(config("worker", PLAIN_URL, "test"), {
      allowPlainConnection: true,
    });
    expect(made.ok).toBe(true);
    if (made.ok) ended.push(made.value.pool);
  });
});

describe("the unit's clock and wait", () => {
  it("reads the system clock", () => {
    const before = Date.now();
    const now = systemClock.now();
    expect(now).toBeGreaterThanOrEqual(before);
    expect(now).toBeLessThanOrEqual(Date.now());
  });

  it("waits the time asked, ends early on abort, and at once when already aborted", async () => {
    jest.useFakeTimers();
    try {
      let done = false;
      const waiting = realSleep(1_000).then(() => (done = true));
      await jest.advanceTimersByTimeAsync(999);
      expect(done).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      await waiting;
      expect(done).toBe(true);

      const controller = new AbortController();
      let aborted = false;
      const stopped = realSleep(60_000, controller.signal).then(() => (aborted = true));
      await jest.advanceTimersByTimeAsync(10);
      controller.abort();
      await stopped;
      expect(aborted).toBe(true);
      expect(jest.getTimerCount()).toBe(0);

      const already = new AbortController();
      already.abort();
      await expect(realSleep(60_000, already.signal)).resolves.toBeUndefined();
      expect(jest.getTimerCount()).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });
});

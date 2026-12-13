// feedback-insights (founder decision after Group 1): the role pools with a mocked `pg` driver —
// settings, TLS refusal outside tests, the timeout that destroys a connection, and the mapping of
// driver and server errors to Result codes (security-design sections 2 and 5; TS-2). No database.
const fakeClient = { query: jest.fn(), release: jest.fn() };
const fakePool = { connect: jest.fn(), on: jest.fn(), end: jest.fn() };
jest.mock("pg", () => ({
  Pool: jest.fn(() => fakePool),
  types: { getTypeParser: jest.fn(() => "default-parser") },
}));

import { Pool } from "pg";
import {
  CONNECTION_WAIT_MS,
  createRecordPool,
  IDLE_CLOSE_MS,
  MAX_LIFETIME_SECONDS,
  RECORD_ROLE_ENV,
  recordPoolConfig,
} from "@/units/feedback-insights/store/pg/pool";

const VERIFIED = "postgres://writer@db.example.test:5432/records?sslmode=verify-full";
const PLAIN = "postgres://writer@db.example.test:5432/records";

const code = (r: { ok: boolean; error?: { code: string; reason: string } }) =>
  r.ok ? "ok" : `${r.error?.code}:${r.error?.reason}`;

beforeEach(() => {
  jest.clearAllMocks();
  fakePool.connect.mockResolvedValue(fakeClient);
});

describe("recordPoolConfig", () => {
  it("builds the role's limits with verified TLS", () => {
    const config = recordPoolConfig("reader", {
      max: 2,
      connectionString: VERIFIED,
      profile: "launch",
    });
    expect(config.ok).toBe(true);
    if (!config.ok) return;
    expect(config.value).toMatchObject({
      connectionString: VERIFIED,
      max: 2,
      query_timeout: 15_000,
      connectionTimeoutMillis: CONNECTION_WAIT_MS,
      idleTimeoutMillis: IDLE_CLOSE_MS,
      maxLifetimeSeconds: MAX_LIFETIME_SECONDS,
      ssl: { rejectUnauthorized: true },
    });
    const writer = recordPoolConfig("writer", {
      max: 5,
      connectionString: VERIFIED,
      profile: "launch",
    });
    expect(writer.ok && writer.value.query_timeout).toBe(5_000);
  });

  it.each(["launch", "skeleton"] as const)(
    "refuses plain or unverified TLS in the %s profile",
    (profile) => {
      for (const url of [PLAIN, `${PLAIN}?sslmode=require`]) {
        expect(code(recordPoolConfig("writer", { max: 1, connectionString: url, profile }))).toBe(
          "VALIDATION_FAILED:the record store needs sslmode=verify-full",
        );
      }
    },
  );

  it("allows a plain connection only in the test profile, with no TLS settings", () => {
    const config = recordPoolConfig("total", { max: 1, connectionString: PLAIN, profile: "test" });
    expect(config.ok && config.value.ssl).toBeUndefined();
  });

  it("reads the role's variable and the profile from the environment", () => {
    const env = { [RECORD_ROLE_ENV.deletion]: PLAIN, NODE_ENV: "test" };
    expect(recordPoolConfig("deletion", { max: 2, env }).ok).toBe(true);
    expect(code(recordPoolConfig("deletion", { max: 2, env: { NODE_ENV: "test" } }))).toBe(
      "VALIDATION_FAILED:RECORD_STORE_DELETION_DATABASE_URL is not set",
    );
    expect(
      recordPoolConfig("deletion", { max: 2, env: { ...env, NODE_ENV: "production" } }).ok,
    ).toBe(false);
  });

  it("refuses a malformed connection string and a pool size outside 1 to 5", () => {
    expect(
      code(recordPoolConfig("writer", { max: 1, connectionString: "not a url", profile: "test" })),
    ).toBe("VALIDATION_FAILED:RECORD_STORE_WRITER_DATABASE_URL is not a connection string");
    for (const max of [0, 6, 1.5]) {
      expect(recordPoolConfig("writer", { max, connectionString: PLAIN, profile: "test" }).ok).toBe(
        false,
      );
    }
  });

  it("parses instants to ISO strings and bigint counts to numbers", () => {
    const config = recordPoolConfig("writer", { max: 1, connectionString: PLAIN, profile: "test" });
    if (!config.ok) throw new Error("config");
    const parsers = config.value.types as { getTypeParser(oid: number): (v: string) => unknown };
    expect(parsers.getTypeParser(1184)("2026-01-01 12:00:00+00")).toBe("2026-01-01T12:00:00.000Z");
    expect(parsers.getTypeParser(20)("42")).toBe(42);
    expect(parsers.getTypeParser(25)).toBe("default-parser");
  });
});

describe("createRecordPool", () => {
  function pool() {
    const created = createRecordPool("writer", {
      max: 1,
      connectionString: PLAIN,
      profile: "test",
    });
    if (!created.ok) throw new Error("pool");
    return created.value;
  }

  it("refuses bad settings without creating a pool", () => {
    expect(
      createRecordPool("writer", { max: 1, connectionString: PLAIN, profile: "launch" }).ok,
    ).toBe(false);
    expect(Pool).not.toHaveBeenCalled();
  });

  it("answers the rows of a parameterised query and returns the connection", async () => {
    fakeClient.query.mockResolvedValue({ rows: [{ n: 1 }] });
    const p = pool();
    expect(fakePool.on).toHaveBeenCalledWith("error", expect.any(Function));
    (fakePool.on.mock.calls[0][1] as () => void)();
    expect(await p.query("SELECT $1", [1])).toEqual({ ok: true, value: [{ n: 1 }] });
    expect(fakeClient.query).toHaveBeenCalledWith("SELECT $1", [1]);
    expect(fakeClient.release).toHaveBeenCalledWith();
    await p.query("SELECT 1");
    expect(fakeClient.query).toHaveBeenLastCalledWith("SELECT 1", []);
    await p.end();
    expect(fakePool.end).toHaveBeenCalled();
  });

  it("destroys a connection whose query hit the client time limit", async () => {
    fakeClient.query.mockRejectedValue(new Error("Query read timeout"));
    expect(code(await pool().query("SELECT 1"))).toBe(
      "STORE_UNAVAILABLE:record store time limit reached",
    );
    expect(fakeClient.release).toHaveBeenCalledWith(true);
  });

  it.each([
    ["HBR01", "INTERNAL:clock-out-of-bounds"],
    ["22023", "VALIDATION_FAILED:invalid-argument"],
    ["22007", "VALIDATION_FAILED:invalid-argument"],
    ["22P02", "VALIDATION_FAILED:invalid-argument"],
    ["23505", "VALIDATION_FAILED:invalid-argument"],
    ["42501", "INTERNAL:permission denied"],
    ["57014", "STORE_UNAVAILABLE:record store time limit reached"],
    ["08006", "STORE_UNAVAILABLE:record store unavailable"],
  ])("maps server error %s to %s and returns the connection", async (pgCode, expected) => {
    fakeClient.query.mockRejectedValue(Object.assign(new Error("server error"), { code: pgCode }));
    expect(code(await pool().query("SELECT 1"))).toBe(expected);
    expect(fakeClient.release).toHaveBeenCalledWith(undefined);
  });

  it("answers STORE_UNAVAILABLE when no connection can be had, or for a thrown non-error", async () => {
    fakePool.connect.mockRejectedValueOnce(new Error("timeout exceeded when trying to connect"));
    expect(code(await pool().query("SELECT 1"))).toBe("STORE_UNAVAILABLE:record store unavailable");
    fakeClient.query.mockRejectedValueOnce(undefined);
    expect(code(await pool().query("SELECT 1"))).toBe("STORE_UNAVAILABLE:record store unavailable");
  });
});

// The test-set environment (code-generation Step 1 ground rules; security-design section 10;
// NFR7.1, NFR7.12): each process holds only its own credentials, refusals name the variable and
// never its value. Every value here is made up.
import { readTestSetConfig, startupChecks } from "@/units/test-set-quality";

const FAKE_SECRET = "made-up-secret-value-0001";
const code = (r: { ok: boolean; error?: { code: string; reason: string } }) =>
  r.ok ? undefined : r.error?.code;

describe("readTestSetConfig", () => {
  it("reads a web process with its app database, web file credential, S3 location and quotas", () => {
    const r = readTestSetConfig({
      TEST_SET_PROCESS: "web",
      TEST_SET_APP_DATABASE_URL: "postgres://made-up@localhost/test",
      TEST_SET_FILE_WEB_ACCESS_KEY_ID: "made-up-id",
      TEST_SET_FILE_WEB_SECRET_ACCESS_KEY: FAKE_SECRET,
      TEST_SET_S3_ENDPOINT: "http://127.0.0.1:9000",
      TEST_SET_S3_REGION: "us-east-1",
      TEST_SET_PAGES_BUCKET: "made-up-pages",
      TEST_SET_WORKING_BUCKET: "made-up-working",
      TEST_SET_PAGES_QUOTA_BYTES: "1000",
      TEST_SET_WORKING_QUOTA_BYTES: "2000",
      TEST_SET_STORE_CLOSED: "1",
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toMatchObject({
      process: "web",
      storeClosed: true,
      databaseUrls: { app: "postgres://made-up@localhost/test" },
      fileCredentials: { app: { accessKeyId: "made-up-id" } },
      s3: { pagesBucket: "made-up-pages", workingBucket: "made-up-working" },
      quotas: { pagesBytes: 1000, workingBytes: 2000 },
      renderer: { transport: "child" },
    });
  });

  it("reads a worker with the socket renderer transport", () => {
    const r = readTestSetConfig({
      TEST_SET_PROCESS: "worker",
      TEST_SET_JOB_DATABASE_URL: "postgres://made-up@localhost/job",
      TEST_SET_RENDERER_TRANSPORT: "socket",
      TEST_SET_RENDERER_SOCKET: "/run/made-up.sock",
    });
    expect(r.ok && r.value.renderer).toEqual({ transport: "socket", socket: "/run/made-up.sock" });
  });

  it.each([
    [{ TEST_SET_PROCESS: "batch" }, "TEST_SET_PROCESS"],
    [{ TEST_SET_MIGRATION_DATABASE_URL: "postgres://x" }, "TEST_SET_MIGRATION_DATABASE_URL"],
    [{ TEST_SET_JOB_DATABASE_URL: "postgres://x" }, "TEST_SET_JOB_DATABASE_URL"],
    [
      { TEST_SET_FILE_RENDER_SECRET_ACCESS_KEY: FAKE_SECRET },
      "TEST_SET_FILE_RENDER_SECRET_ACCESS_KEY",
    ],
    [{ TEST_SET_FILE_WEB_ACCESS_KEY_ID: "made-up-id" }, "TEST_SET_FILE_WEB_ACCESS_KEY_ID"],
    [{ TEST_SET_STORE_CLOSED: "yes" }, "TEST_SET_STORE_CLOSED"],
    [{ TEST_SET_S3_ENDPOINT: "http://127.0.0.1:9000" }, "TEST_SET_S3"],
    [{ TEST_SET_PAGES_QUOTA_BYTES: "lots" }, "TEST_SET_PAGES_QUOTA_BYTES"],
    [{ TEST_SET_WORKING_QUOTA_BYTES: "0" }, "TEST_SET_WORKING_QUOTA_BYTES"],
    [{ TEST_SET_RENDERER_TRANSPORT: "http" }, "TEST_SET_RENDERER_TRANSPORT"],
    [
      { TEST_SET_RENDERER_TRANSPORT: "socket", TEST_SET_RENDERER_SOCKET: "relative.sock" },
      "TEST_SET_RENDERER_SOCKET",
    ],
  ])("refuses %j, naming %s and never a value", (env, name) => {
    const r = readTestSetConfig({ TEST_SET_PROCESS: "web", ...env });
    expect(code(r)).toBe("VALIDATION_FAILED");
    if (r.ok) return;
    expect(r.error.reason).toContain(name);
    expect(r.error.reason).not.toContain(FAKE_SECRET);
    expect(r.error.reason).not.toContain("made-up-id");
  });
});

describe("startupChecks", () => {
  it("refuses a test-setup decision in production and the beta hand-over with no decision", () => {
    expect(
      code(
        startupChecks({ nodeEnv: "production", decisionOrigin: "test-setup", betaEnabled: false }),
      ),
    ).toBe("VALIDATION_FAILED");
    expect(
      code(startupChecks({ nodeEnv: "test", decisionOrigin: undefined, betaEnabled: true })),
    ).toBe("VALIDATION_FAILED");
    expect(
      startupChecks({ nodeEnv: "production", decisionOrigin: "staff", betaEnabled: true }).ok,
    ).toBe(true);
  });
});

// Step 1 (ground rule "Secrets and environment names"; security-design sections 1, 14 and 15; NFR7.2,
// NFR8.7, BR8.6): the configuration reads only its own names, refuses a credential the process does
// not need, and refuses the beta in the launch profile. A refusal names the variable, never its value.
import {
  DEFAULT_PERMITS,
  INTAKE_ENV_NAMES,
  checkPermitRows,
  readIntakeConfig,
} from "@/units/document-intake/config";

const SECRET = "s3cr3t-value-never-shown";
const WEB_FILE = {
  DOCUMENT_INTAKE_FILE_WEB_ACCESS_KEY_ID: "webkey",
  DOCUMENT_INTAKE_FILE_WEB_SECRET_ACCESS_KEY: SECRET,
};
const S3 = {
  DOCUMENT_INTAKE_S3_ENDPOINT: "https://s3.example.invalid",
  DOCUMENT_INTAKE_S3_REGION: "ap-south-1",
  DOCUMENT_INTAKE_BUCKET: "hbc-intake",
};
const reasonOf = (r: { ok: boolean; error?: { reason: string } }) => (r.ok ? "" : r.error!.reason);

describe("document-intake configuration (Step 1)", () => {
  it("reads a web process with its own credentials, the bucket and the defaults", () => {
    const config = readIntakeConfig(
      {
        DOCUMENT_INTAKE_WEB_DATABASE_URL: "postgres://x/y?sslmode=verify-full",
        ...WEB_FILE,
        ...S3,
      },
      "test",
    );
    expect(config.ok).toBe(true);
    if (!config.ok) return;
    expect(config.value.process).toBe("web");
    expect(config.value.databaseUrl).toContain("verify-full");
    expect(config.value.fileCredential?.accessKeyId).toBe("webkey");
    expect(config.value.s3?.bucket).toBe("hbc-intake");
    expect(config.value.permits).toBe(DEFAULT_PERMITS);
    expect(config.value.renderer).toEqual({ transport: "child" });
    expect(config.value.betaEnabled).toBe(false);
  });

  it("refuses the worker's credentials on the web process, naming the variable only", () => {
    const config = readIntakeConfig(
      { DOCUMENT_INTAKE_WORKER_DATABASE_URL: `postgres://u:${SECRET}@h/d` },
      "test",
    );
    expect(config.ok).toBe(false);
    expect(reasonOf(config)).toContain("DOCUMENT_INTAKE_WORKER_DATABASE_URL");
    expect(reasonOf(config)).not.toContain(SECRET);
  });

  it("refuses the web credentials and the probe token on the worker", () => {
    expect(readIntakeConfig({ DOCUMENT_INTAKE_PROCESS: "worker", ...WEB_FILE }, "test").ok).toBe(
      false,
    );
    const probe = readIntakeConfig(
      { DOCUMENT_INTAKE_PROCESS: "worker", DOCUMENT_INTAKE_PROBE_TOKEN: "a".repeat(40) },
      "test",
    );
    expect(reasonOf(probe)).toContain("DOCUMENT_INTAKE_PROBE_TOKEN");
  });

  it("refuses the migration URL in any running process", () => {
    for (const kind of ["web", "worker"]) {
      const config = readIntakeConfig(
        { DOCUMENT_INTAKE_PROCESS: kind, DOCUMENT_INTAKE_MIGRATION_DATABASE_URL: "postgres://m" },
        "test",
      );
      expect(reasonOf(config)).toContain("migration step only");
    }
  });

  it("refuses half a credential, half the bucket and an unknown process kind", () => {
    expect(readIntakeConfig({ DOCUMENT_INTAKE_FILE_WEB_ACCESS_KEY_ID: "k" }, "test").ok).toBe(
      false,
    );
    expect(readIntakeConfig({ DOCUMENT_INTAKE_BUCKET: "b" }, "test").ok).toBe(false);
    expect(readIntakeConfig({ DOCUMENT_INTAKE_PROCESS: "renderer" }, "test").ok).toBe(false);
  });

  it("reads the worker with its own credentials", () => {
    const config = readIntakeConfig(
      {
        DOCUMENT_INTAKE_PROCESS: "worker",
        DOCUMENT_INTAKE_WORKER_DATABASE_URL: "postgres://w",
        DOCUMENT_INTAKE_FILE_WORKER_ACCESS_KEY_ID: "wk",
        DOCUMENT_INTAKE_FILE_WORKER_SECRET_ACCESS_KEY: SECRET,
      },
      "skeleton",
    );
    expect(config.ok && config.value.process).toBe("worker");
    expect(config.ok && config.value.fileCredential?.accessKeyId).toBe("wk");
  });

  it("accepts the three renderer forms, and the socket form only with an absolute socket path", () => {
    expect(readIntakeConfig({ DOCUMENT_INTAKE_RENDERER_TRANSPORT: "container" }, "test").ok).toBe(
      true,
    );
    const socket = readIntakeConfig(
      {
        DOCUMENT_INTAKE_RENDERER_TRANSPORT: "socket",
        DOCUMENT_INTAKE_RENDERER_SOCKET: "/run/x.sock",
      },
      "test",
    );
    expect(socket.ok && socket.value.renderer).toEqual({
      transport: "socket",
      socket: "/run/x.sock",
    });
    expect(readIntakeConfig({ DOCUMENT_INTAKE_RENDERER_TRANSPORT: "socket" }, "test").ok).toBe(
      false,
    );
    expect(
      readIntakeConfig(
        {
          DOCUMENT_INTAKE_RENDERER_TRANSPORT: "child",
          DOCUMENT_INTAKE_RENDERER_SOCKET: "/run/x.sock",
        },
        "test",
      ).ok,
    ).toBe(false);
    expect(readIntakeConfig({ DOCUMENT_INTAKE_RENDERER_TRANSPORT: "docker" }, "test").ok).toBe(
      false,
    );
  });

  it("reads the permit count, the quota and a probe token in the expected form", () => {
    const config = readIntakeConfig(
      {
        DOCUMENT_INTAKE_PERMITS: "6",
        DOCUMENT_INTAKE_BUCKET_QUOTA_BYTES: "5000000000",
        DOCUMENT_INTAKE_PROBE_TOKEN: "p".repeat(40),
      },
      "test",
    );
    expect(config.ok && config.value.permits).toBe(6);
    expect(config.ok && config.value.bucketQuotaBytes).toBe(5_000_000_000);
    expect(config.ok && config.value.probeToken).toBe("p".repeat(40));
    expect(readIntakeConfig({ DOCUMENT_INTAKE_PERMITS: "0" }, "test").ok).toBe(false);
    expect(readIntakeConfig({ DOCUMENT_INTAKE_PERMITS: "17" }, "test").ok).toBe(false);
    expect(readIntakeConfig({ DOCUMENT_INTAKE_PROBE_TOKEN: "short" }, "test").ok).toBe(false);
  });

  it("keeps the beta off by default, turns it on in a test profile, and refuses it at launch (BR8.6)", () => {
    expect(readIntakeConfig({}, "skeleton").ok && readIntakeConfig({}, "skeleton")).toMatchObject({
      value: { betaEnabled: false },
    });
    const on = readIntakeConfig({ DOCUMENT_INTAKE_BETA: "1" }, "test");
    expect(on.ok && on.value.betaEnabled).toBe(true);
    const launch = readIntakeConfig({ DOCUMENT_INTAKE_BETA: "1" }, "launch");
    expect(reasonOf(launch)).toContain("BR8.6");
    expect(readIntakeConfig({ DOCUMENT_INTAKE_BETA: "yes" }, "test").ok).toBe(false);
  });

  it("checks the permit count against the permit rows", () => {
    expect(checkPermitRows({ permits: 4 }, 4).ok).toBe(true);
    expect(checkPermitRows({ permits: 4 }, 6).ok).toBe(false);
  });

  it("names only document-intake variables, every one with the unit prefix", () => {
    for (const name of INTAKE_ENV_NAMES) expect(name).toMatch(/^DOCUMENT_INTAKE_[A-Z0-9_]+$/);
    expect(new Set(INTAKE_ENV_NAMES).size).toBe(INTAKE_ENV_NAMES.length);
  });
});

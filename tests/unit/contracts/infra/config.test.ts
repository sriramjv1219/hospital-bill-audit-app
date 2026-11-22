// Step 8: runtime configuration and the adapter allow-list (BR9.4, BR10.6, NFR19.1).
import os from "node:os";
import path from "node:path";
import {
  ADAPTER_ALLOW_LIST,
  isAdapterAllowed,
  readBuildProfile,
  readRuntimeConfig,
  readSiteOrigin,
  readTmpRoot,
} from "@/contracts/server/config/runtimeConfig";
import {
  processSingleton,
  resetProcessSingleton,
} from "@/contracts/server/config/processSingleton";

function value<T>(result: { ok: true; value: T } | { ok: false; error: { code: string } }) {
  return result.ok ? result.value : result.error.code;
}

describe("build profile", () => {
  it.each(["test", "skeleton", "launch"])("reads %s", (profile) => {
    expect(value(readBuildProfile({ APP_BUILD_PROFILE: profile }))).toBe(profile);
  });

  it("refuses an unknown profile", () => {
    expect(value(readBuildProfile({ APP_BUILD_PROFILE: "production" }))).toBe("VALIDATION_FAILED");
    expect(value(readBuildProfile({ APP_BUILD_PROFILE: "Skeleton" }))).toBe("VALIDATION_FAILED");
  });

  it("defaults by NODE_ENV when unset, and refuses an unset profile in production", () => {
    expect(value(readBuildProfile({ NODE_ENV: "test" }))).toBe("test");
    expect(value(readBuildProfile({ NODE_ENV: "development" }))).toBe("skeleton");
    expect(value(readBuildProfile({ NODE_ENV: "production" }))).toBe("VALIDATION_FAILED");
  });
});

describe("adapter allow-list (NFR19.1)", () => {
  it("allows only the recorded-output adapter in test and skeleton builds", () => {
    expect(ADAPTER_ALLOW_LIST.test).toEqual(["recorded-output"]);
    expect(ADAPTER_ALLOW_LIST.skeleton).toEqual(["recorded-output"]);
    expect(isAdapterAllowed("skeleton", "recorded-output")).toBe(true);
    expect(isAdapterAllowed("skeleton", "some-reading-service")).toBe(false);
  });

  it("allows nothing at launch until a service passes the data-processor check", () => {
    expect(ADAPTER_ALLOW_LIST.launch).toEqual([]);
    expect(isAdapterAllowed("launch", "recorded-output")).toBe(false);
    expect(Object.isFrozen(ADAPTER_ALLOW_LIST.test)).toBe(true);
  });
});

describe("site origin and temporary folder", () => {
  it("reads a bare origin", () => {
    expect(value(readSiteOrigin({ SITE_ORIGIN: "http://localhost:3100" }))).toBe(
      "http://localhost:3100",
    );
    expect(value(readSiteOrigin({ SITE_ORIGIN: "https://bill-check.example" }))).toBe(
      "https://bill-check.example",
    );
  });

  it.each(["http://localhost:3100/", "https://x.example/path", "ftp://x.example", "not a url"])(
    "refuses %p",
    (origin) => {
      expect(value(readSiteOrigin({ SITE_ORIGIN: origin }))).toBe("VALIDATION_FAILED");
    },
  );

  it("defaults the origin outside production and refuses an unset one in production", () => {
    expect(value(readSiteOrigin({}))).toBe("http://localhost:3000");
    expect(value(readSiteOrigin({ NODE_ENV: "production" }))).toBe("VALIDATION_FAILED");
  });

  it("uses SKELETON_TMP_DIR or the system temporary folder", () => {
    expect(readTmpRoot({ SKELETON_TMP_DIR: "/tmp/hbc-x" })).toBe(path.resolve("/tmp/hbc-x"));
    expect(readTmpRoot({})).toBe(os.tmpdir());
  });

  it("reads the whole configuration with the beta off", () => {
    expect(
      value(
        readRuntimeConfig({ APP_BUILD_PROFILE: "skeleton", SITE_ORIGIN: "http://localhost:3100" }),
      ),
    ).toEqual({
      profile: "skeleton",
      siteOrigin: "http://localhost:3100",
      tmpRoot: os.tmpdir(),
      betaEnabled: false,
    });
    expect(value(readRuntimeConfig({ APP_BUILD_PROFILE: "x" }))).toBe("VALIDATION_FAILED");
    expect(value(readRuntimeConfig({ SITE_ORIGIN: "bad" }))).toBe("VALIDATION_FAILED");
  });
});

describe("process singleton", () => {
  afterEach(() => resetProcessSingleton("test-singleton"));

  it("creates once per process and keeps the instance on globalThis", () => {
    const create = jest.fn(() => ({ id: 1 }));
    const first = processSingleton("test-singleton", create);
    expect(processSingleton("test-singleton", create)).toBe(first);
    expect(create).toHaveBeenCalledTimes(1);
    const holder = (globalThis as Record<symbol, Map<string, unknown>>)[
      Symbol.for("hbc.contracts.process-singletons")
    ];
    expect(holder.get("test-singleton")).toBe(first);
  });

  it("keeps nothing when creation throws, and creates again after a reset", () => {
    expect(() =>
      processSingleton("test-singleton", () => {
        throw new Error("start-up refused");
      }),
    ).toThrow("start-up refused");
    const created = processSingleton("test-singleton", () => "ok");
    expect(created).toBe("ok");
    resetProcessSingleton("test-singleton");
    expect(processSingleton("test-singleton", () => "again")).toBe("again");
  });
});

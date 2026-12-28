// Step 10: container start-up checks (BR5.3, BR5.8, BR9.4, BR10.6, NFR19.1).
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { SessionDataOwner } from "@/contracts/types/interfaces/c6";
import type { RuntimeConfig } from "@/contracts/server/config/runtimeConfig";
import { deletionList, entitiesOwnedBy } from "@/contracts/server/registry/sessionKeyed";
import {
  StartupRefused,
  createContainer,
  getContainer,
  resetContainer,
} from "@/contracts/standins/container";
import { ReaderGateway } from "@/units/bill-analysis/reading/gateway";

let root: string;
beforeAll(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "hbc-container-"));
});
afterAll(() => rm(root, { recursive: true, force: true }));

function config(profile: RuntimeConfig["profile"]): RuntimeConfig {
  return { profile, siteOrigin: "http://localhost:3100", tmpRoot: root, betaEnabled: false };
}

describe("createContainer", () => {
  it.each(["test", "skeleton"] as const)(
    "starts in the %s profile with the gateway over the recorded-output adapter",
    (profile) => {
      const c = createContainer(config(profile));
      expect(c.adapter).toBeInstanceOf(ReaderGateway);
      expect(c.adapter.name).toBe("recorded-output");
      expect(Object.keys(c.owners)).toEqual(deletionList());
    },
  );

  it("refuses to start in the launch profile: no stand-in at launch (BR10.6)", () => {
    expect(() => createContainer(config("launch"))).toThrow(StartupRefused);
    expect(() => createContainer(config("launch"))).toThrow(/launch/);
  });

  it("refuses an adapter that is not on the profile's allow-list (BR9.4, NFR19.1)", () => {
    const service = {
      name: "some-reading-service",
      schemaVersion: 1 as const,
      readPage: jest.fn(),
    };
    expect(() => createContainer(config("skeleton"), { adapter: service })).toThrow(/allow-list/);
    expect(service.readPage).not.toHaveBeenCalled();
  });

  it("wires every registry owner with exactly its registry entries (BR5.3)", () => {
    const c = createContainer(config("test"));
    for (const owner of deletionList()) {
      expect([...c.owners[owner].listSessionKeyedEntities()].sort()).toEqual(
        entitiesOwnedBy(owner).sort(),
      );
    }
  });

  it("refuses to start when an owner's declared entities drift from the registry (BR5.3)", () => {
    const drift = (unit: string, owner: SessionDataOwner): SessionDataOwner =>
      unit === "bill-analysis"
        ? {
            deleteSessionData: (s) => owner.deleteSessionData(s),
            listSessionKeyedEntities: () => ["Case", "CheckRun"],
          }
        : owner;
    expect(() => createContainer(config("test"), { wrapOwner: drift })).toThrow(
      /not wired correctly/,
    );
  });

  it("refuses to start when a registry owner is not wired (BR5.8)", () => {
    const unwire = (unit: string, owner: SessionDataOwner) =>
      (unit === "feedback-insights" ? undefined : owner) as SessionDataOwner;
    expect(() => createContainer(config("test"), { wrapOwner: unwire })).toThrow(
      /feedback-insights is not wired/,
    );
  });

  it("registers the scheduled jobs with the worker, rules-access's relay and retention and test-set-quality's five among them (D-CD9)", () => {
    const c = createContainer(config("test"));
    expect(c.caseProcessing.runner.names()).toEqual([
      // session-privacy's idle sweep is registered again by its Step 33 (Group 3); until then
      // idle sessions end at 30:00 on their next request (CN-SP14).
      "consented-record-deletion",
      "access-log-relay",
      "access-log-retention",
      // test-set-quality Steps 34, 48 and 50.
      "test-set-quarantine-sweep",
      "test-set-withdrawal-retry",
      "test-set-render",
      "test-set-promotion-settle",
      "test-set-export-build",
      "document-intake-sweep",
    ]);
  });
});

describe("getContainer (process-wide)", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
    resetContainer();
  });

  it("builds one container per process from the environment", () => {
    process.env.APP_BUILD_PROFILE = "skeleton";
    process.env.SKELETON_TMP_DIR = root;
    const first = getContainer();
    expect(getContainer()).toBe(first);
    expect(first.config).toEqual(expect.objectContaining({ profile: "skeleton", tmpRoot: root }));
    resetContainer();
    expect(getContainer()).not.toBe(first);
  });

  it("refuses to start from a launch or unknown profile", () => {
    process.env.APP_BUILD_PROFILE = "launch";
    expect(() => getContainer()).toThrow(StartupRefused);
    process.env.APP_BUILD_PROFILE = "whatever";
    expect(() => getContainer()).toThrow(/configuration refused/);
  });
});

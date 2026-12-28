// Step 40: the owner list (BR6.4, BR6.5; contracts BR5.2, BR5.4; NFR7.8). The deletion list is
// derived from the session-keyed registry and is every owner unit other than session-privacy; every
// owner the container wires answers `deleteSessionData` again with the same success; and the owner
// schemas the sweep's housekeeping calls are the ones the owner migrations are generated for.
// Synthetic sessions and the synthetic bill fixture only.
import type { OwnerUnit } from "@/contracts/server/registry/sessionKeyed";
import { deletionList, SESSION_KEYED_ENTITIES } from "@/contracts/server/registry/sessionKeyed";
import { OWNER_SCHEMAS } from "@/units/session-privacy";
import { OWNER_SCHEMAS as MIGRATED_OWNER_SCHEMAS } from "../../../../scripts/session-privacy/owner-migration";
import {
  openSession,
  processAll,
  readFixture,
  testContainer,
  upload,
  type TestContainer,
} from "../../contracts/harness/standIns";
import { captureLogs, type CapturedLogs } from "../../contracts/harness/logCapture";

const ALL_UNITS: readonly OwnerUnit[] = [
  "session-privacy",
  "document-intake",
  "bill-analysis",
  "case-processing",
  "findings-report",
  "feedback-insights",
];

describe("the owner list and safe repeats (Step 40)", () => {
  let env: TestContainer;
  let logs: CapturedLogs;
  beforeAll(async () => {
    logs = captureLogs();
    env = await testContainer();
  });
  afterAll(async () => {
    env.c.shutdown();
    await env.cleanup();
    logs.stop();
  });

  it("is every owner unit in the registry other than session-privacy, in registry order", () => {
    const owners = deletionList();
    expect(owners).not.toContain("session-privacy");
    const registered = [...new Set(SESSION_KEYED_ENTITIES.map((e) => e.ownerUnit))].filter(
      (unit) => unit !== "session-privacy",
    );
    expect(owners).toEqual(registered);
    expect([...owners].sort()).toEqual(ALL_UNITS.filter((u) => u !== "session-privacy").sort());
  });

  it("is exactly the owners the container hands to session-privacy", () => {
    expect(Object.keys(env.c.owners).sort()).toEqual([...deletionList()].sort());
  });

  it("every owner's deleteSessionData answers the same success when repeated, with and without data", async () => {
    const withData = await openSession(env.c);
    await upload(env.c, withData, await readFixture("skeleton-bill.pdf"));
    await processAll(env.c, withData);
    const empty = await openSession(env.c);
    for (const owner of deletionList()) {
      for (const sessionId of [withData, empty]) {
        const first = await env.c.owners[owner].deleteSessionData(sessionId);
        const again = await env.c.owners[owner].deleteSessionData(sessionId);
        expect({ owner, first }).toEqual({ owner, first: { ok: true, value: { deleted: true } } });
        expect({ owner, again }).toEqual({ owner, again: { ok: true, value: { deleted: true } } });
      }
    }
  });

  it("the sweep's owner schemas are the ones the owner migrations are generated for", () => {
    expect([...OWNER_SCHEMAS]).toEqual(MIGRATED_OWNER_SCHEMAS.map((o) => o.schema));
  });
});

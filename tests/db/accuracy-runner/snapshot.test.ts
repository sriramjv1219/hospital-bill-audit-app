// The accuracy snapshot command on real PostgreSQL (accuracy-runner plan Steps 15 and 16; Q10 A;
// C13 change note CN-18), in the database job. Its own throwaway database per test (never the shared
// `test-db.mjs` container's default database): migrations, the SYNTHETIC sample load through
// `load-sample.ts`, the first ops account from the builder's set-up path, and the set-up command
// `runSnapshotExport` (not a C13 operation; review R-01). The exported file loads through `loadSnapshotFile`, every source in it says synthetic, the
// export is logged on the command channel and refused without ops, and its bytes equal the web
// export's for the same library version. Synthetic data only.
import path from "node:path";
import type { StaffId } from "@/contracts/types/ids";
import { okVoid } from "@/contracts/server/errors/result";
import { newSecretToken } from "@/contracts/server/ids/newId";
import { createRulesAccess } from "@/units/rules-access";
import type { AccessGate } from "@/units/rules-access/accessGate";
import { InternalAccess } from "@/units/rules-access/auth/internalAccess";
import { runSnapshotExport } from "@/units/rules-access/setup/commands";
import { PgAccessStore } from "@/units/rules-access/store/pgAccessStore";
import { PgRulesAccessStore } from "@/units/rules-access/store/pgStore";
import { SNAPSHOT_BUILDER, exportFromDatabase } from "@/scripts/accuracy/snapshot";
import { createTestDatabase, describeDb, type TestDatabase } from "../rules-access/dbHarness";

const REPO = path.resolve(__dirname, "../../..");

/** Every `source` value anywhere in a parsed JSON value. */
function sources(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) value.forEach((v) => sources(v, out));
  else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value)) {
      if (k === "source" && typeof v === "string") out.push(v);
      else sources(v, out);
    }
  }
  return out;
}

describeDb("the accuracy snapshot command on PostgreSQL", () => {
  let db: TestDatabase;
  beforeEach(async () => {
    db = await createTestDatabase();
  });
  afterEach(async () => {
    await db.drop();
  });

  async function stores() {
    const store = new PgRulesAccessStore({ connectionString: db.url, max: 2 });
    const access = new PgAccessStore({ connectionString: db.url, max: 1 });
    return { store, access };
  }

  it("exports a file that loadSnapshotFile accepts, with every source synthetic", async () => {
    const exported = await exportFromDatabase(db.url, REPO);
    if (!exported.ok) throw new Error(exported.reason);
    const unit = createRulesAccess({ store: new PgRulesAccessStore({ connectionString: db.url }) });
    const loaded = await unit.loadSnapshotFile(exported.bytes);
    if (!loaded.ok) throw new Error(loaded.error.code);
    expect(loaded.value.checks.length).toBeGreaterThan(0);
    // The snapshot file's strict shape has no source field: provenance lives on the library's
    // changes and item revisions. So the file holds no `source` at all, and every change and every
    // edit behind the exported version says synthetic.
    expect(sources(JSON.parse(Buffer.from(exported.bytes).toString("utf8")))).toEqual([]);
    const lib = new PgRulesAccessStore({ connectionString: db.url, max: 1 });
    try {
      const changes = await lib.listChanges({ limit: 200 });
      if (!changes.ok) throw new Error(changes.error.code);
      expect(changes.value.rows.length).toBeGreaterThan(0);
      let synthetic = 0;
      for (const row of changes.value.rows) {
        expect(row.change.source).toMatch(/^SYNTHETIC - NOT REAL DATA/);
        const full = await lib.getChange(row.change.changeId);
        if (!full.ok || !full.value) throw new Error("change missing");
        // Every edit read from the sample files says synthetic. The launch load also writes its own
        // edits (the labelling settings and the declaration sync), labelled "... by launch load":
        // made by the code, never read from a file.
        const edited = sources(full.value.edits);
        expect(edited.length).toBe(full.value.edits.length);
        for (const s of edited) {
          expect(s).toMatch(/^(SYNTHETIC - NOT REAL DATA|[a-z ]+ by launch load$)/);
        }
        synthetic += edited.filter((s) => s.startsWith("SYNTHETIC - NOT REAL DATA")).length;
      }
      expect(synthetic).toBeGreaterThan(0);
    } finally {
      await lib.close();
    }

    const { store, access } = await stores();
    try {
      const log = await access.readLog({ limit: 200 });
      if (!log.ok) throw new Error(log.error.code);
      const entries = log.value.rows.filter((e) => e.action === "export");
      expect(entries).toEqual([
        expect.objectContaining({
          action: "export",
          targetType: "rule-snapshot",
          targetId: loaded.value.ruleLibraryVersion,
          channel: "command",
        }),
      ]);
    } finally {
      await store.close();
      await access.close();
    }
  });

  it("is refused without the ops role and gives the web export's bytes for the same version", async () => {
    const exported = await exportFromDatabase(db.url, REPO);
    if (!exported.ok) throw new Error(exported.reason);
    const { store, access } = await stores();
    try {
      const nonOps = "stf_SyntheticDomainAdmin01" as StaffId;
      const added = await access.withAccountsLock((tx) =>
        tx.insertAccount({
          staffId: nonOps,
          displayName: "Synthetic domain admin",
          roles: ["domain-admin"],
          issuer: SNAPSHOT_BUILDER.issuer,
          subject: "synthetic-domain-admin",
          active: true,
          createdAt: new Date().toISOString(),
        }),
      );
      expect(added.ok).toBe(true);
      const refused = await runSnapshotExport(store, access, { staffId: nonOps });
      expect(refused).toMatchObject({
        exitCode: 1,
        lines: [expect.stringContaining("ROLE_DENIED")],
      });

      const allowAll: AccessGate = {
        requireRole: async () => okVoid(),
        requireStepUp: async () => okVoid(),
        log: async () => okVoid(),
      };
      const web = createRulesAccess({
        store,
        gate: allowAll,
        access: new InternalAccess({
          store: access,
          settings: {
            cookieKey: Buffer.from(newSecretToken(), "base64url"),
            signedOutPath: "/internal",
          },
        }),
      });
      const webExport = await web.exportSnapshotFile({ staffId: nonOps });
      if (!webExport.ok) throw new Error(webExport.error.code);
      expect(Buffer.from(webExport.value).equals(Buffer.from(exported.bytes))).toBe(true);
    } finally {
      await store.close();
      await access.close();
    }
  });
});
